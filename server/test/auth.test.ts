import { describe, expect, it } from 'vitest';
import {
  createSession, failureCount, login, MAX_FAILURES_PER_HOUR, newToken, passwordMatches, SESSION_DAYS, tokenHash, verifySession,
} from '../src/auth';
import { createDb } from './helpers/fakeDb';

const DAY = 86400_000;

describe('Auth', () => {
  it('Passwortvergleich über Hashes', async () => {
    expect(await passwordMatches('geheim', 'geheim')).toBe(true);
    expect(await passwordMatches('geheim', 'Geheim')).toBe(false);
    expect(await passwordMatches('', 'geheim')).toBe(false);
    expect(await passwordMatches('ä'.repeat(1000), 'ä'.repeat(1000))).toBe(true);
  });

  it('Tokens sind 32 Byte base64url', () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(t);
  });

  it('speichert nur den Hash des Tokens, Ablauf nach 90 Tagen', async () => {
    const db = createDb();
    const now = Date.UTC(2026, 11, 9);
    const token = await createSession(db, now);
    const rows = db.raw.prepare('SELECT token_hash, expires_at FROM sessions').all() as Array<{ token_hash: string; expires_at: number }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(await tokenHash(token));
    expect(rows[0].token_hash).not.toContain(token);
    expect(rows[0].expires_at).toBe(now + SESSION_DAYS * DAY);
    expect(await verifySession(db, token, now + 89 * DAY)).toBe(true);
    expect(await verifySession(db, token, now + 90 * DAY)).toBe(false);
    expect(await verifySession(db, 'falsch', now)).toBe(false);
  });

  it('Login und Rate-Limit: 10 Fehlversuche pro IP und Stunde', async () => {
    const db = createDb();
    const t0 = Date.UTC(2026, 11, 9, 10);
    for (let i = 0; i < MAX_FAILURES_PER_HOUR; i++) {
      const r = await login(db, 'richtig', 'falsch', '1.2.3.4', t0 + i * 1000);
      expect(r).toMatchObject({ ok: false, status: 401 });
    }
    // jetzt gesperrt – auch mit richtigem Passwort
    expect(await login(db, 'richtig', 'richtig', '1.2.3.4', t0 + 20_000)).toMatchObject({ ok: false, status: 429 });
    // andere IP nicht betroffen
    expect(await login(db, 'richtig', 'richtig', '5.6.7.8', t0 + 20_000)).toMatchObject({ ok: true });
    // nach einer Stunde wieder möglich
    expect(await failureCount(db, '1.2.3.4', t0 + 3600_000 + 10_000)).toBe(0);
    const ok = await login(db, 'richtig', 'richtig', '1.2.3.4', t0 + 3600_000 + 10_000);
    expect(ok.ok).toBe(true);
  });

  it('fehlendes APP_PASSWORD → 500', async () => {
    const db = createDb();
    expect(await login(db, undefined, 'x', 'ip')).toMatchObject({ ok: false, status: 500 });
    expect(await login(db, 'a', 42, 'ip')).toMatchObject({ ok: false, status: 401 });
  });
});
