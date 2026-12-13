import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SyncClient } from '../sync';
import { ProjectStore, ProjectsSnapshot } from './store';

/**
 * Projekt-Store der App: lädt die Offline-Kopie, gleicht mit jedem Dokument-Abgleich mit ab (Start, Vordergrund,
 * online, regelmäßig – siehe SyncClient.addSyncHook), sofort nach dem Anmelden und entprellt nach Änderungen.
 */
export function useProjects(client: SyncClient): { store: ProjectStore; snap: ProjectsSnapshot } {
  const [store] = useState(() => new ProjectStore(client));
  useEffect(() => {
    void store.load().then(() => { if (client.loggedIn) void store.sync(true); });
    const off = client.addSyncHook(() => store.sync(true));
    // Anmelden/Abmelden: sofort abgleichen bzw. Ansicht aktualisieren
    let was = client.loggedIn;
    const unsub = client.subscribe(() => {
      if (client.loggedIn !== was) {
        was = client.loggedIn;
        store.refresh();
        if (was) void store.sync(true);
        else store.stop();
      }
    });
    const onOnline = () => { store.failures = 0; store.retryAt = 0; void store.sync(true); };
    window.addEventListener('online', onOnline);
    return () => { off(); unsub(); window.removeEventListener('online', onOnline); store.stop(); };
  }, [client, store]);
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { store, snap };
}
