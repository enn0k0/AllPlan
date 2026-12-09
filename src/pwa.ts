import { registerSW } from 'virtual:pwa-register';

/**
 * Offline-Unterstützung: registriert den Service Worker. Liegt eine neue Version bereit,
 * erscheint unten ein Hinweis „Neue Version verfügbar – Neu laden“.
 */
export function setupPwa() {
  if (!('serviceWorker' in navigator)) return;
  const update = registerSW({
    onNeedRefresh() {
      if (document.querySelector('.pwa-update')) return;
      const bar = document.createElement('div');
      bar.className = 'pwa-update';
      bar.setAttribute('role', 'status');
      bar.innerHTML = '<span>Neue Version verfügbar</span>';
      const reload = document.createElement('button');
      reload.textContent = 'Neu laden';
      reload.onclick = () => update(true);
      const later = document.createElement('button');
      later.textContent = 'Später';
      later.className = 'ghost';
      later.onclick = () => bar.remove();
      bar.append(reload, later);
      document.body.append(bar);
    },
    onRegisteredSW(_url, reg) {
      // Beim Zurückkehren in die App und stündlich nach Updates schauen
      if (!reg) return;
      const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, 60 * 60 * 1000);
    },
  });
}
