/**
 * Push-Mitteilungen: reine Hilfsfunktionen (Einstellungen prüfen, Deep Links aus Mitteilungen lesen).
 * Browser-Teil (Service Worker, PushManager, Server-Aufrufe) in push.ts.
 */
import type { NotifySettings, ReminderChannel } from './types';

export const DEFAULT_BRIEFING_AT = 7 * 60;
export const DEFAULT_QUIET = { from: 22 * 60, to: 7 * 60 };


const minute = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1440 ? v : undefined);

/** Nur gültige Werte behalten (die Einstellungen landen auch beim Server, der sie selbst noch einmal prüft). */
export function normalizeNotify(raw: unknown): NotifySettings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: NotifySettings = {};
  for (const k of ['missed', 'briefing', 'weekly'] as const) if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  const b = minute(r.briefingAt);
  if (b !== undefined) out.briefingAt = b;
  const qf = minute(r.quietFrom), qt = minute(r.quietTo);
  if (qf !== undefined && qt !== undefined) { out.quietFrom = qf; out.quietTo = qt; }
  return out;
}

/**
 * Kanal der Erinnerungen (wie beim Server, push/plan.ts): Ist der Apple-Abgleich eingerichtet und eingeschaltet,
 * kommen sie über Apple Kalender (VALARM); sonst per Push (Geräte mit aktivem Push) bzw. als Mitteilung der App.
 * Das frühere „Erinnerungen über“ (`notify.channel`) entfällt und wird beim Normalisieren verworfen.
 */
export const reminderChannel = (appleActive: boolean): ReminderChannel => (appleActive ? 'apple' : 'push');

export interface DeepLink {
  date: string;
  block?: string;
  event?: string;
}

const DATE_RE = /^\d{4}-\d{2}-(0[1-9]|[12]\d|3[01])$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;

/** Ziel aus einer Mitteilung (`?day=YYYY-MM-DD&block=<id>` bzw. `&event=<id>` oder Nachricht des Service Workers). */
export function parseDeepLink(x: URLSearchParams | Record<string, unknown> | null | undefined): DeepLink | null {
  if (!x) return null;
  const get = (k: string) => (x instanceof URLSearchParams ? x.get(k) : typeof x[k] === 'string' ? (x[k] as string) : null);
  const date = get('day') ?? get('date');
  if (!date || !DATE_RE.test(date)) return null;
  const out: DeepLink = { date };
  const block = get('block'), event = get('event');
  if (block && ID_RE.test(block)) out.block = block;
  else if (event && ID_RE.test(event)) out.event = event;
  return out;
}

/** URL ohne die Deep-Link-Parameter (für history.replaceState). */
export function stripDeepLink(href: string): string {
  const u = new URL(href);
  for (const k of ['day', 'block', 'event']) u.searchParams.delete(k);
  return u.pathname + (u.searchParams.toString() ? `?${u.searchParams}` : '') + u.hash;
}

/** base64url → Bytes (applicationServerKey für pushManager.subscribe). */
export function urlBase64ToBytes(s: string): Uint8Array {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/** Gleicher Schlüssel? (applicationServerKey eines bestehenden Abonnements gegen den des Servers) */
export function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** iPhone/iPad (auch iPadOS, das sich als Mac ausgibt). */
export function isIos(ua: string, maxTouchPoints = 0): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/** Kurzer Gerätename als Vorschlag für die Geräteliste. */
export function deviceLabel(ua: string, maxTouchPoints = 0): string {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} (${os})` : browser;
}
