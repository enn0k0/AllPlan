/**
 * Web Push im Browser: Abonnement beim Push-Dienst des Browsers anlegen und beim AllPlan-Server anmelden.
 * Der Service Worker (public/push-sw.js, per importScripts im generierten sw.js) zeigt die Mitteilungen an.
 */
import type { SyncClient } from './sync';
import { deviceLabel, isIos, sameKey, urlBase64ToBytes } from './notify';

const KEY = 'allplan:push';

/** Auf diesem Gerät angemeldetes Abonnement (id beim Server, endpoint beim Push-Dienst). */
export interface LocalPush { id: string; endpoint: string; serverUrl: string }

export interface ServerPushKey { configured: boolean; publicKey: string | null }

export interface PushDevice {
  id: string;
  label: string | null;
  userAgent: string | null;
  host: string;
  createdAt: number;
  lastSuccess: number | null;
  lastError: string | null;
}

export function readLocalPush(): LocalPush | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && typeof v.id === 'string' && typeof v.endpoint === 'string' ? (v as LocalPush) : null;
  } catch { return null; }
}

function writeLocalPush(v: LocalPush | null) {
  try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* egal */ }
}

export type Support = 'ok' | 'unsupported' | 'ios-home-screen' | 'no-sw';

const standalone = () =>
  (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || (navigator as { standalone?: boolean }).standalone === true;

/** Kann dieses Gerät Push? iOS/iPadOS: nur als App vom Home-Bildschirm (ab iOS 16.4). */
export function pushSupport(): Support {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return 'unsupported';
  const ios = isIos(navigator.userAgent, navigator.maxTouchPoints);
  if (ios && !standalone()) return 'ios-home-screen';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') return ios ? 'ios-home-screen' : 'unsupported';
  return 'ok';
}

/** Registrierung des Service Workers (im Entwicklungsserver gibt es keinen → null). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  return reg.active ? reg : Promise.race([navigator.serviceWorker.ready, new Promise<null>(r => setTimeout(() => r(null), 5000))]);
}

export const serverKey = (c: SyncClient) => c.request<ServerPushKey>('GET', '/api/push/key');
export const listDevices = (c: SyncClient) => c.request<{ configured: boolean; subscriptions: PushDevice[] }>('GET', '/api/push/subscriptions');
export const revokeDevice = (c: SyncClient, id: string) => c.request<{ ok: boolean; removed: number }>('POST', '/api/push/unsubscribe', { id });
export const sendTest = (c: SyncClient, id?: string) => c.request<{ sent: number }>('POST', '/api/push/test', id ? { id } : {});

/** Ist dieses Gerät angemeldet (lokal gemerkt und beim Browser noch abonniert)? */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null;
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/**
 * Aktiviert Push auf diesem Gerät. Muss direkt aus einem Tippen/Klick aufgerufen werden (Safari verlangt das für
 * die Erlaubnis); `publicKey` deshalb vorher laden.
 */
export async function enablePush(c: SyncClient, publicKey: string): Promise<LocalPush> {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied'
    ? 'Mitteilungen sind für AllPlan blockiert – bitte in den Einstellungen des Browsers bzw. des Systems erlauben.'
    : 'Mitteilungen wurden nicht erlaubt.');
  const reg = await registration();
  if (!reg) throw new Error('Kein Service Worker aktiv – bitte die installierte bzw. gebaute App verwenden und neu laden.');
  const key = urlBase64ToBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // Abonnement mit einem anderen Server-Schlüssel (Schlüssel getauscht) ist wertlos → neu abonnieren
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe().catch(() => false); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  const r = await c.request<{ id: string }>('POST', '/api/push/subscribe', {
    subscription: sub.toJSON(), label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints),
  });
  const local: LocalPush = { id: r.id, endpoint: sub.endpoint, serverUrl: c.getState().serverUrl };
  writeLocalPush(local);
  return local;
}

/** Deaktiviert Push auf diesem Gerät (beim Server und beim Browser). */
export async function disablePush(c: SyncClient): Promise<void> {
  const local = readLocalPush();
  const sub = await currentSubscription().catch(() => null);
  try {
    if (local) await revokeDevice(c, local.id);
    else if (sub) await c.request('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
  } finally {
    writeLocalPush(null);
    await sub?.unsubscribe().catch(() => false);
  }
}

/** Wurde dieses Gerät beim Server entfernt (z. B. von einem anderen Gerät aus)? Dann lokal vergessen. */
export function forgetLocalIfRevoked(devices: PushDevice[]): LocalPush | null {
  const local = readLocalPush();
  if (local && !devices.some(d => d.id === local.id)) { writeLocalPush(null); return null; }
  return local;
}

/**
 * Beim Start: Hat der Browser das Abonnement erneuert (anderer endpoint), beim Server neu anmelden. Ohne Erlaubnis
 * oder ohne lokales Abonnement passiert nichts (keine Nachfrage ohne Tippen).
 */
export async function refreshSubscription(c: SyncClient): Promise<void> {
  const local = readLocalPush();
  if (!local || !c.loggedIn || pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
  const sub = await currentSubscription();
  if (sub && sub.endpoint === local.endpoint) return;
  const key = await serverKey(c);
  if (!key.configured || !key.publicKey) return;
  await revokeDevice(c, local.id).catch(() => undefined);
  writeLocalPush(null);
  await enablePush(c, key.publicKey);
}
