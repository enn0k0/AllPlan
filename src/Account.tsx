import { MutableRefObject, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { migrate } from './store';
import { AppleMode, AppleStatus, appleProgressText as progressText, appleSummaryText as summaryText, errorText, FirstChoice, SyncClient, SyncState } from './sync';
import type { Data } from './types';
import { safeHex } from './appleCalendars';
import { Advanced } from './Advanced';
import './account.css';

export const PLANNER = 'planner';

/** Lokal nichts Nennenswertes? (alle Listen leer, außer vom Server verwalteten) */
function isEmptyDoc(d: unknown): boolean {
  if (typeof d !== 'object' || d === null) return true;
  return Object.entries(d as Record<string, unknown>).every(([k, v]) => k === 'external' || k === 'appleCalendars' || !Array.isArray(v) || v.length === 0);
}

/**
 * Sync-Client für das Planer-Dokument. `apply` übernimmt einen Stand (normalisieren + neu planen) ohne
 * Rückgängig-Eintrag; jede Änderung von `data` wird gemeldet und – falls inhaltlich neu – hochgeladen.
 */
export function usePlannerSync(data: Data, dataRef: MutableRefObject<Data>, setData: (d: Data) => void, plan: (d: Data) => Data): SyncClient {
  const planRef = useRef(plan);
  planRef.current = plan;
  const [client] = useState(() => {
    const c = new SyncClient();
    c.register<Data>(PLANNER, {
      get: () => dataRef.current,
      // migrate statt normalize: Stände älterer App-Versionen (z. B. v2 ohne Orte) werden wie lokal migriert
      normalize: d => migrate(d),
      apply: d => {
        const next = planRef.current(migrate(d));
        dataRef.current = next;
        setData(next);
        return next;
      },
      isEmpty: isEmptyDoc,
    });
    return c;
  });

  useEffect(() => client.start(window), [client]);
  useEffect(() => client.localChanged(PLANNER), [client, data]);
  return client;
}

export const useSyncState = (client: SyncClient): SyncState => useSyncExternalStore(client.subscribe, client.getState);

/**
 * Apple-Abgleich eingerichtet und eingeschaltet? (bestimmt den Kanal der Erinnerungen, siehe reminderChannel in
 * notify.ts). null = unbekannt (nicht angemeldet oder Status nicht ladbar). Wird nach jeder Synchronisierung neu geladen.
 */
export function useAppleActive(client: SyncClient): boolean | null {
  const s = useSyncState(client);
  const [active, setActive] = useState<boolean | null>(null);
  useEffect(() => {
    if (!s.loggedIn) { setActive(null); return; }
    let live = true;
    client.appleStatus().then(st => { if (live) setActive(!!(st.configured && st.enabled)); }, () => { if (live) setActive(null); });
    return () => { live = false; };
  }, [client, s.loggedIn, s.lastSync]);
  return active;
}

const fmtTime = (t: number | string | null | undefined) => {
  if (!t) return '';
  const d = new Date(t);
  if (isNaN(d.getTime())) return '';
  const today = new Date().toDateString() === d.toDateString();
  return today ? `heute ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

/* ---------------- Symbol im Kopf ---------------- */

export function SyncBadge({ client, onOpen }: { client: SyncClient; onOpen: () => void }) {
  const s = useSyncState(client);
  if (!s.loggedIn && !s.expired) return null;
  const [icon, title, cls] = {
    off: ['', '', ''],
    synced: ['✓', `Synchronisiert${s.lastSync ? ` (${fmtTime(s.lastSync)})` : ''}`, 'ok'],
    syncing: ['⟳', 'Synchronisierung läuft …', 'busy'],
    offline: ['⏸', 'Offline – Änderungen werden später übertragen', 'off'],
    error: ['⚠', `${s.message ?? 'Fehler bei der Synchronisierung'} – Antippen öffnet die Einstellungen`, 'err'],
  }[s.status];
  if (!icon) return null;
  return (
    <button className={`sync-badge ${cls}`} title={title} aria-label={title} onClick={s.status === 'error' ? onOpen : undefined}>
      <span aria-hidden>{icon}</span>
    </button>
  );
}

/* ---------------- Konto & Sync ---------------- */

export function AccountPanel({ client, data, update }: {
  client: SyncClient;
  /** Planer-Daten für Apple-Einstellungen, die im Dokument liegen (z. B. settings.appleWindows) */
  data?: Data; update?: (fn: (d: Data) => Data) => void;
}) {
  const s = useSyncState(client);
  const [url, setUrl] = useState(s.serverUrl);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const login = async () => {
    setBusy(true); setErr(null);
    try {
      await client.login(url, pw);
      setPw('');
    } catch (e) { setErr(errorText(e)); }
    setBusy(false);
  };
  const choose = async (c: FirstChoice) => {
    if (c === 'local' && !confirm('Die Daten auf dem Server werden durch die Daten dieses Geräts ersetzt. Fortfahren?')) return;
    setBusy(true);
    try { await client.resolveFirst(PLANNER, c); } catch { /* steht im Status */ }
    setBusy(false);
  };

  const statusText = {
    off: '', synced: `Synchronisiert${s.lastSync ? ` · ${fmtTime(s.lastSync)}` : ''}`, syncing: 'Synchronisierung läuft …',
    offline: 'Offline – Änderungen werden später übertragen.', error: s.message ?? 'Fehler',
  }[s.status];

  if (!s.loggedIn) {
    return (
      <div className="panel form account">
        <h3>Konto &amp; Sync</h3>
        {s.expired
          ? <p className="acc-msg err">Sitzung abgelaufen – bitte neu anmelden. Deine Änderungen bleiben bis dahin auf diesem Gerät.</p>
          : <p className="muted">Optional: Mit deinem AllPlan-Server synchronisierst du mehrere Geräte und Apple Kalender. Ohne Anmeldung bleiben die Daten nur in diesem Browser.</p>}
        <form noValidate onSubmit={e => { e.preventDefault(); void login(); }}>
          <label className="field"><span>Server-Adresse</span>
            <input type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="url" placeholder="https://allplan-api.<dein-name>.workers.dev" value={url} onChange={e => setUrl(e.target.value)} />
          </label>
          <label className="field"><span>Passwort</span>
            <input type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} />
          </label>
          {err && <p className="acc-msg err" role="alert">{err}</p>}
          <button className="primary" type="submit" disabled={busy || !url.trim() || !pw}>{busy ? 'Anmelden …' : 'Anmelden'}</button>
        </form>
        {s.expired && <div className="row"><button onClick={() => void client.logout()}>Nicht mehr synchronisieren</button></div>}
      </div>
    );
  }

  return (
    <div className="panel form account">
      <h3>Konto &amp; Sync</h3>
      <p><b>Angemeldet</b> <span className="muted">bei {s.serverUrl.replace(/^https?:\/\//, '')}</span></p>
      {statusText && <p className={`acc-msg ${s.status === 'error' ? 'err' : 'muted'}`}>{statusText}</p>}
      {s.pending.some(p => p.name === PLANNER) && (
        <div className="card">
          <p><b>Auf dem Server und auf diesem Gerät gibt es schon Daten.</b> Was soll gelten?</p>
          <div className="acc-choices">
            <button className="primary" disabled={busy} onClick={() => choose('merge')}>Zusammenführen</button>
            <button disabled={busy} onClick={() => choose('server')}>Server-Daten übernehmen</button>
            <button className="danger" disabled={busy} onClick={() => choose('local')}>Lokale Daten hochladen (überschreibt Server)</button>
          </div>
          <p className="muted small">„Zusammenführen“ behält Einträge von beiden Seiten; bei gleichen Einträgen gilt dieses Gerät.</p>
        </div>
      )}
      <div className="row">
        <button onClick={() => void client.syncNow()} disabled={s.status === 'syncing' && busy}>Jetzt synchronisieren</button>
        <button onClick={() => void client.logout()}>Abmelden</button>
      </div>
      <AppleSection client={client} data={data} update={update} />
    </div>
  );
}

/* ---------------- Apple Kalender ---------------- */

function AppleSection({ client, data, update }: { client: SyncClient; data?: Data; update?: (fn: (d: Data) => Data) => void }) {
  const [st, setSt] = useState<AppleStatus | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ err: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try { setSt(await client.appleStatus()); setLoadErr(null); } catch (e) { setLoadErr(errorText(e)); }
  }, [client]);
  // Nach jedem Abgleich neu laden – Einstellungen können auf einem anderen Gerät geändert worden sein
  const lastSync = useSyncState(client).lastSync;
  useEffect(() => { void load(); }, [load, lastSync]);
  // Während ein Abgleich läuft, den Fortschritt nachladen
  useEffect(() => {
    if (!st?.progress) return;
    const h = setInterval(() => void load(), 5000);
    return () => clearInterval(h);
  }, [st?.progress, load]);

  const save = async (p: { enabled?: boolean; mode?: AppleMode; read?: string[] }) => {
    if (!st) return;
    const prev = st;
    setSt({ ...st, ...('enabled' in p ? { enabled: !!p.enabled } : {}), ...(p.mode ? { mode: p.mode } : {}),
      calendars: p.read ? st.calendars.map(c => ({ ...c, read: p.read!.includes(c.id) })) : st.calendars });
    try { await client.appleSettings(p); await load(); } catch (e) { setSt(prev); setResult({ err: true, text: errorText(e) }); }
  };
  const syncApple = async () => {
    setBusy(true); setResult(null);
    try { setResult(summaryText(await client.appleSync())); } catch (e) { setResult({ err: true, text: errorText(e) }); }
    await load();
    setBusy(false);
  };

  const cals = (st?.calendars ?? []).filter(c => !c.isAllPlan && (!c.components || c.components.includes('VEVENT')));
  const prog = progressText(st?.progress);

  return (
    <div className="apple">
      <h3>Apple Kalender</h3>
      {!st && !loadErr && <p className="muted">Lade Status …</p>}
      {loadErr && <p className="acc-msg err">Status konnte nicht geladen werden: {loadErr}</p>}
      {st && <>
        <p>Eingerichtet: <b>{st.configured ? 'ja' : 'nein'}</b></p>
        {!st.configured && (
          <p className="acc-msg warn">Auf dem Server fehlen die Apple-Zugangsdaten (Secrets <code>APPLE_ID</code> und <code>APPLE_APP_PASSWORD</code>).
            Die Anleitung steht in <code>server/README.md</code>.</p>
        )}
        <label className="acc-check">
          <input type="checkbox" checked={st.enabled} disabled={!st.configured} onChange={e => void save({ enabled: e.target.checked })} />
          Mit Apple Kalender abgleichen
        </label>
        {st.enabled && <>
          <p className="field-label muted small">Diese Kalender als feste Termine lesen:</p>
          {cals.length ? (
            <ul className="acc-cals">
              {cals.map(c => (
                <li key={c.id}>
                  <label className="acc-check">
                    <input type="checkbox" checked={c.read}
                      onChange={e => void save({ read: cals.filter(x => (x.id === c.id ? e.target.checked : x.read)).map(x => x.id) })} />
                    <span className="acc-dot" style={{ background: safeHex(c.color) ?? 'var(--event)' }} />
                    <span>{c.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : <p className="muted small">Die Kalenderliste erscheint nach dem ersten Abgleich.</p>}
          <Advanced form="settings-apple" summary={[st.mode === 'manual' && 'nur auf Knopfdruck', !!data?.settings.appleWindows && 'Zeitfenster nach Apple']}>
            <div className="acc-mode" role="radiogroup" aria-label="Abgleich">
              <label className="acc-check"><input type="radio" name="apple-mode" checked={st.mode !== 'manual'} onChange={() => void save({ mode: 'auto' })} />Automatisch (alle 15 min)</label>
              <label className="acc-check"><input type="radio" name="apple-mode" checked={st.mode === 'manual'} onChange={() => void save({ mode: 'manual' })} />Nur auf Knopfdruck</label>
            </div>
            {data && update && <>
              <label className="acc-check">
                <input type="checkbox" checked={!!data.settings.appleWindows}
                  onChange={e => { const on = e.target.checked; update(d => ({ ...d, settings: { ...d.settings, appleWindows: on } })); }} />
                Zeitfenster an Orten auch nach Apple übertragen
              </label>
              <p className="muted small">Gilt für alle Orte. Als „frei“ (blockiert in Apple nichts). Blöcke in einem Zeitfenster bekommen immer
                die Adresse des Orts.</p>
            </>}
          </Advanced>
          <div className="row">
            <button className="primary" disabled={busy || !st.configured} onClick={() => void syncApple()}>{busy ? 'Gleiche ab …' : 'Jetzt mit Apple abgleichen'}</button>
          </div>
        </>}
        <p className="muted small acc-status">
          Letzter Abgleich: {fmtTime(st.lastSync) || 'noch nie'}
          {prog && <> · {prog}</>}
        </p>
        {st.lastError && <p className="acc-msg err">{st.lastError}</p>}
        {result && <p className={`acc-msg ${result.err ? 'err' : 'muted'}`}>{result.text}</p>}
      </>}
      <p className="muted small">
        Deine geplanten Blöcke landen im Kalender „AllPlan“. Orte, Notizen und Erinnerungen werden mit übertragen.
        Solange der Abgleich eingeschaltet ist, kommen Erinnerungen automatisch über Apple Kalender (als Mitteilung auf dem iPhone, auch wenn
        AllPlan geschlossen ist) und nicht zusätzlich per Push.
      </p>
    </div>
  );
}
