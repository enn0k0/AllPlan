/**
 * „In Apple Kalender öffnen“ für Apple-Termine (ExternalEvent): Auf iPhone/iPad/Mac öffnet `calshow:<Sekunden>` die
 * Kalender-App an diesem Zeitpunkt (Sekunden seit 2001-01-01 00:00 UTC, dem Referenzdatum von Apple). Auf anderen
 * Geräten gibt es die App nicht – dort führt der Knopf zu iCloud Kalender im Browser.
 *
 * Ein Link (<a href>) ist eine Navigation der obersten Ebene: Die Content-Security-Policy der App (vite.config.ts)
 * regelt keine Navigationen, eigene URL-Schemata werden also nicht blockiert.
 */
import { isIos } from './notify';
import { parseISODate } from './time';

/** 2001-01-01T00:00:00Z in ms (Apple „reference date“). */
export const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

export const ICLOUD_CALENDAR = 'https://www.icloud.com/calendar/';

/** iPhone, iPad (auch mit „Desktop-Website“, meldet sich als Mac mit Touch) oder Mac. */
export function isApplePlatform(ua: string, maxTouchPoints = 0, platform = ''): boolean {
  return isIos(ua, maxTouchPoints) || /Macintosh|Mac OS X/.test(ua) || /^Mac/.test(platform);
}

/** Sekunden seit 2001-01-01 (UTC) für Tag + Minute in der Zeitzone des Geräts. */
export function appleSeconds(date: string, min: number): number {
  const d = parseISODate(date);
  d.setHours(0, Math.max(0, min), 0, 0);
  return Math.round((d.getTime() - APPLE_EPOCH_MS) / 1000);
}

export interface AppleLink { href: string; label: string; app: boolean }

/** Link zum Termin: Kalender-App (Apple-Geräte, Beginn des Termins) oder iCloud Kalender im Browser. */
export function appleCalendarLink(ev: { date: string; start: number; allDay?: boolean }, nav: { userAgent: string; maxTouchPoints?: number; platform?: string }): AppleLink {
  if (isApplePlatform(nav.userAgent, nav.maxTouchPoints ?? 0, nav.platform ?? ''))
    return { href: `calshow:${appleSeconds(ev.date, ev.allDay ? 0 : ev.start)}`, label: 'In Apple Kalender öffnen', app: true };
  return { href: ICLOUD_CALENDAR, label: 'In iCloud Kalender öffnen', app: false };
}

/** Für den Browser: Angaben des aktuellen Geräts. */
export const currentNav = () =>
  typeof navigator === 'undefined' ? { userAgent: '' } : { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, platform: navigator.platform };
