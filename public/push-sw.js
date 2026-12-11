/*
 * AllPlan: Web-Push im Service Worker. Wird vom generierten sw.js (vite-plugin-pwa/Workbox) per importScripts
 * geladen; das Vorab-Caching bleibt unverändert. Nachrichtenformat: server/CLIENT_CONTRACT.md („Web Push“).
 */
/* eslint-disable no-restricted-globals */
self.addEventListener('push', event => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = { body: event.data ? event.data.text() : '' }; }
  const str = v => (typeof v === 'string' ? v : '');
  const title = str(m.title).slice(0, 200) || 'AllPlan';
  const options = {
    body: str(m.body).slice(0, 1500),
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    lang: 'de',
    data: { date: str(m.date), block: str(m.block), event: str(m.event), kind: str(m.kind) },
  };
  if (str(m.tag)) { options.tag = str(m.tag).slice(0, 100); options.renotify = true; }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const d = event.notification.data || {};
  const url = new URL(self.registration.scope);
  if (d.date) url.searchParams.set('day', d.date);
  if (d.block) url.searchParams.set('block', d.block);
  else if (d.event) url.searchParams.set('event', d.event);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(c => c.url.startsWith(self.registration.scope));
    if (win) {
      // Offene App: dorthin wechseln und den Tag/Eintrag öffnen lassen (kein Neuladen)
      await win.focus().catch(() => undefined);
      win.postMessage({ type: 'allplan-open', date: d.date, block: d.block, event: d.event });
      return;
    }
    await self.clients.openWindow(url.href);
  })());
});
