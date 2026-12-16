import { useCallback, useEffect, useState } from 'react';
import type { Data, NotifySettings } from './types';
import { errorText, SyncClient } from './sync';
import { useAppleActive, useSyncState } from './Account';
import { Advanced } from './Advanced';
import { hmToMin, minToHm } from './time';
import { alarmsText } from './extras';
import { DEFAULT_BRIEFING_AT, DEFAULT_QUIET, reminderChannel } from './notify';
import {
  currentSubscription, disablePush, enablePush, forgetLocalIfRevoked, listDevices, PushDevice, pushSupport, readLocalPush, revokeDevice,
  sendTest, ServerPushKey, serverKey,
} from './push';

type Update = (fn: (d: Data) => Data) => void;

const fmtDate = (t: number | null) => (t ? new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

/**
 * Einstellungen → „Benachrichtigungen“: Push auf diesem Gerät ein-/ausschalten, Arten der Mitteilungen, Ruhezeit,
 * Testnachricht, angemeldete Geräte. Die Einstellungen liegen in data.settings.notify (synchronisiert); welche
 * Geräte Push bekommen, verwaltet der Server.
 */
export function NotificationsPanel({ data, update, client }: { data: Data; update: Update; client: SyncClient }) {
  const n = data.settings.notify ?? {};
  const set = (p: Partial<NotifySettings>) =>
    update(d => ({ ...d, settings: { ...d.settings, notify: { ...(d.settings.notify ?? {}), ...p } } }));
  const sync = useSyncState(client);
  const support = pushSupport();
  const [key, setKey] = useState<ServerPushKey | null>(null);
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [localId, setLocalId] = useState<string | null>(() => readLocalPush()?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ err: boolean; text: string } | null>(null);
  const [perm, setPerm] = useState(() => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission));

  const load = useCallback(async () => {
    if (!client.loggedIn) { setKey(null); setDevices(null); return; }
    try {
      const k = await serverKey(client);
      setKey(k);
      if (k.configured) {
        const l = await listDevices(client);
        setDevices(l.subscriptions);
        // Gerät anderswo entfernt oder Browser-Abonnement weg → lokal nicht mehr als aktiv anzeigen
        let local = forgetLocalIfRevoked(l.subscriptions);
        if (local && support === 'ok' && !(await currentSubscription().catch(() => null))) local = null;
        setLocalId(local?.id ?? null);
      }
    } catch (e) { setMsg({ err: true, text: errorText(e) }); }
  }, [client, support]);
  useEffect(() => { void load(); }, [load, sync.loggedIn]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setMsg(null);
    try { const t = await fn(); if (t) setMsg({ err: false, text: t }); } catch (e) { setMsg({ err: true, text: errorText(e) }); }
    if (typeof Notification !== 'undefined') setPerm(Notification.permission);
    await load();
    setBusy(false);
  };

  const enable = () => run(async () => {
    if (!key?.publicKey) throw new Error('Der Server hat keinen Schlüssel geliefert.');
    const l = await enablePush(client, key.publicKey);
    setLocalId(l.id);
    return 'Mitteilungen sind auf diesem Gerät aktiv.';
  });
  const disable = () => run(async () => { await disablePush(client); setLocalId(null); return 'Mitteilungen auf diesem Gerät ausgeschaltet.'; });
  const test = () => run(async () => {
    const r = await sendTest(client);
    return r.sent ? `Testnachricht an ${r.sent === 1 ? '1 Gerät' : `${r.sent} Geräte`} gesendet.` : 'Kein Gerät hat die Testnachricht angenommen.';
  });
  const revoke = (d: PushDevice) => run(async () => {
    if (d.id === localId) { await disablePush(client); setLocalId(null); } else await revokeDevice(client, d.id);
    return `„${d.label ?? d.host}“ entfernt.`;
  });

  const apple = useAppleActive(client);
  const channel = reminderChannel(!!apple);
  const quiet = n.quietFrom !== undefined && n.quietTo !== undefined;
  const active = !!localId;

  return (
    <div className="panel form notify">
      <h3>Benachrichtigungen</h3>
      <p className="muted small">Push-Mitteilungen kommen vom AllPlan-Server – auch wenn die App geschlossen ist (alle 15 Minuten geprüft).</p>

      {!sync.loggedIn && <p className="acc-msg warn">Zuerst oben bei deinem AllPlan-Server anmelden.</p>}
      {sync.loggedIn && key && !key.configured && (
        <p className="acc-msg warn" role="status"><b>Server nicht eingerichtet.</b> Es fehlen die VAPID-Schlüssel (Secrets <code>VAPID_PUBLIC_KEY</code>,{' '}
          <code>VAPID_PRIVATE_KEY</code>, <code>VAPID_SUBJECT</code>); Anleitung in <code>server/README.md</code>.</p>
      )}
      {support === 'ios-home-screen' && (
        <p className="acc-msg warn">Auf iPhone und iPad funktionieren Mitteilungen nur, wenn AllPlan zum Home-Bildschirm hinzugefügt wurde
          (iOS/iPadOS 16.4 oder neuer): in Safari „Teilen“ → „Zum Home-Bildschirm“, dann AllPlan von dort öffnen.</p>
      )}
      {support === 'unsupported' && <p className="acc-msg warn">Dieser Browser unterstützt keine Push-Mitteilungen.</p>}
      {perm === 'denied' && support === 'ok' && (
        <p className="acc-msg warn">Mitteilungen sind für AllPlan blockiert. Erlaube sie in den Einstellungen des Browsers bzw. des Systems.</p>
      )}

      <p>Dieses Gerät: <b>{active ? 'aktiv' : 'aus'}</b></p>
      <div className="row">
        {active
          ? <button disabled={busy} onClick={() => void disable()}>Auf diesem Gerät ausschalten</button>
          : <button className="primary" disabled={busy || !sync.loggedIn || !key?.configured || support !== 'ok'} onClick={() => void enable()}>Auf diesem Gerät aktivieren</button>}
        <button disabled={busy || !sync.loggedIn || !key?.configured || !devices?.length} onClick={() => void test()}>Testnachricht senden</button>
      </div>
      {msg && <p className={`acc-msg ${msg.err ? 'err' : 'muted'}`} role={msg.err ? 'alert' : 'status'}>{msg.text}</p>}

      <p className="notify-channel">Erinnerungen kommen <b>{channel === 'apple' ? 'über Apple Kalender' : 'per Push'}</b>
        <span className="muted small"> (automatisch)</span></p>
      <p className="muted small">
        {channel === 'apple'
          ? 'Der Apple-Abgleich ist eingeschaltet: Erinnerungen stehen in Apple Kalender und kommen von dort – per Push kommen dann nur die Mitteilungen unten (keine doppelten).'
          : 'Ohne eingeschalteten Apple-Abgleich kommen Erinnerungen per Push auf die Geräte, auf denen Mitteilungen aktiv sind, sonst als Mitteilung der geöffneten App.'}
        {' '}Vorlaufzeit: die Erinnerungen des Eintrags, sonst die Standard-Erinnerung ({alarmsText(data.settings.defaultAlarms)}, unter „Planung“).
      </p>

      <label className="acc-check"><input type="checkbox" checked={n.missed !== false} onChange={e => set({ missed: e.target.checked })} />
        Verpasste Blöcke melden („Block verpasst – neu planen?“)</label>
      <div className="notify-line">
        <label className="acc-check"><input type="checkbox" checked={!!n.briefing} onChange={e => set({ briefing: e.target.checked })} />Morgen-Briefing um</label>
        <input type="time" aria-label="Uhrzeit des Morgen-Briefings" value={minToHm(n.briefingAt ?? DEFAULT_BRIEFING_AT)} disabled={!n.briefing}
          onChange={e => e.target.value && set({ briefingAt: hmToMin(e.target.value) })} />
      </div>
      <label className="acc-check"><input type="checkbox" checked={!!n.weekly} onChange={e => set({ weekly: e.target.checked })} />
        Wochenbilanz der Ziele (sonntags 18:00)</label>
      <Advanced form="settings-notify" summary={[quiet && `Ruhezeit ${minToHm(n.quietFrom!)}–${minToHm(n.quietTo!)}`, !!devices?.length && `${devices.length} ${devices.length === 1 ? 'Gerät' : 'Geräte'}`]}>
        <div className="notify-line">
          <label className="acc-check"><input type="checkbox" checked={quiet}
            onChange={e => set(e.target.checked ? { quietFrom: DEFAULT_QUIET.from, quietTo: DEFAULT_QUIET.to } : { quietFrom: undefined, quietTo: undefined })} />Ruhezeit</label>
          <input type="time" aria-label="Ruhezeit von" value={minToHm(n.quietFrom ?? DEFAULT_QUIET.from)} disabled={!quiet}
            onChange={e => e.target.value && set({ quietFrom: hmToMin(e.target.value) })} />
          <span>bis</span>
          <input type="time" aria-label="Ruhezeit bis" value={minToHm(n.quietTo ?? DEFAULT_QUIET.to)} disabled={!quiet}
            onChange={e => e.target.value && set({ quietTo: hmToMin(e.target.value) })} />
        </div>
        <p className="muted small">In der Ruhezeit kommen keine Erinnerungen und keine Meldungen zu verpassten Blöcken; Briefing und Wochenbilanz kommen zur gewählten Zeit.
          Zeiten gelten in der Zeitzone des Servers (Standard Europe/Berlin).</p>

        {devices && devices.length > 0 && <>
          <p className="field-label muted small">Angemeldete Geräte:</p>
          <ul className="notify-devices">
            {devices.map(d => (
              <li key={d.id}>
                <span>
                  <b>{d.label ?? d.host}</b>{d.id === localId && ' (dieses Gerät)'}
                  <span className="muted small"> · seit {fmtDate(d.createdAt)}{d.lastSuccess ? ` · zuletzt ${fmtDate(d.lastSuccess)}` : ''}</span>
                  {d.lastError && <span className="acc-msg err small"> · {d.lastError}</span>}
                </span>
                <button disabled={busy} onClick={() => void revoke(d)}>Entfernen</button>
              </li>
            ))}
          </ul>
        </>}
      </Advanced>
    </div>
  );
}
