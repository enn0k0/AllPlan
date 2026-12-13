/**
 * Einstellungen → „Zugriffs-Tokens“: API-Tokens für Claude (MCP) und den Kurzbefehl „Apple Erinnerungen“
 * (siehe server/CLIENT_CONTRACT.md, README „Claude/KI-Zugriff (MCP)“ und docs/shortcuts.md).
 * Der Klartext eines neuen Tokens wird nur einmal angezeigt.
 */
import { useEffect, useState } from 'react';
import { errorText, SyncClient, TokenInfo, TokenList, TokenScope } from '../sync';
import { useSyncState } from '../Account';

const SCOPES: [TokenScope, string][] = [['projects:read', 'Projekte lesen'], ['projects:write', 'Projekte bearbeiten'], ['reminders', 'Apple Erinnerungen']];
const PRESETS: { name: string; scopes: TokenScope[] }[] = [
  { name: 'Claude (MCP)', scopes: ['projects:read', 'projects:write'] },
  { name: 'Kurzbefehl Erinnerungen', scopes: ['reminders'] },
];
const scopeLabel = (s: string) => SCOPES.find(([k]) => k === s)?.[1] ?? s;

const fmt = (t: string | null) => (t ? new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

function Copy({ text, label }: { text: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); }, () => undefined); }}>
      {ok ? '✓ Kopiert' : label}
    </button>
  );
}

export function TokensPanel({ client }: { client: SyncClient }) {
  const { loggedIn } = useSyncState(client);
  const [list, setList] = useState<TokenList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; scopes: TokenScope[] } | null>(null);
  const [created, setCreated] = useState<(TokenInfo & { token: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => client.listTokens().then(r => { setList(r); setErr(null); }, e => setErr(errorText(e)));
  useEffect(() => { if (loggedIn) void load(); }, [loggedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!loggedIn) return null;

  const create = async () => {
    if (!form || !form.name.trim() || !form.scopes.length) return;
    setBusy(true);
    try {
      const r = await client.createToken(form.name.trim().slice(0, 100), form.scopes);
      setCreated(r);
      setForm(null);
      await load();
    } catch (e) { setErr(errorText(e)); }
    setBusy(false);
  };
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await load(); } catch (e) { setErr(errorText(e)); } };
  const tokens = list?.tokens ?? [];
  const active = tokens.filter(t => !t.revokedAt), revoked = tokens.filter(t => t.revokedAt);

  return (
    <div className="panel form tokens">
      <h3>Zugriffs-Tokens</h3>
      <p className="muted small">Damit können <b>Claude</b> (MCP) und der <b>Kurzbefehl für Apple Erinnerungen</b> auf deine Projekte
        zugreifen – nicht auf Termine, Ziele oder dein Passwort. Anleitung: README, Abschnitte „Claude/KI-Zugriff (MCP)“
        und „Apple Erinnerungen abgleichen“, sowie <code>docs/shortcuts.md</code>.</p>
      {list?.mcpUrl && (
        <div className="tok-url"><span className="muted small">MCP-Adresse (für Claude)</span><code>{list.mcpUrl}</code><Copy text={list.mcpUrl} label="Kopieren" /></div>
      )}
      {list?.remindersUrl && (
        <div className="tok-url"><span className="muted small">Adresse für den Kurzbefehl</span><code>{list.remindersUrl}</code><Copy text={list.remindersUrl} label="Kopieren" /></div>
      )}
      {err && <p className="err">{err}</p>}

      {created && (
        <div className="card tok-new" role="status">
          <p><b>Neues Token „{created.name}“</b> – nur jetzt sichtbar, bitte gleich kopieren:</p>
          <code className="tok-secret">{created.token}</code>
          <div className="row"><Copy text={created.token} label="Token kopieren" /><button onClick={() => setCreated(null)}>Fertig</button></div>
        </div>
      )}

      {form ? (
        <form className="card tok-form" onSubmit={e => { e.preventDefault(); void create(); }}>
          <div className="row tok-presets">
            {PRESETS.map(p => <button type="button" key={p.name} onClick={() => setForm({ name: p.name, scopes: [...p.scopes] })}>{p.name}</button>)}
          </div>
          <label className="field"><span>Name</span><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="z. B. Claude Code" maxLength={100} /></label>
          <fieldset className="tok-scopes">
            <legend className="muted small">Berechtigungen</legend>
            {SCOPES.map(([k, l]) => (
              <label key={k} className="abs-check">
                <input type="checkbox" checked={form.scopes.includes(k)}
                  onChange={e => setForm({ ...form, scopes: e.target.checked ? [...form.scopes, k] : form.scopes.filter(x => x !== k) })} />{l}
              </label>
            ))}
          </fieldset>
          <div className="row">
            <button className="primary" type="submit" disabled={busy || !form.name.trim() || !form.scopes.length}>Erstellen</button>
            <button type="button" onClick={() => setForm(null)}>Abbrechen</button>
          </div>
        </form>
      ) : <div className="row"><button onClick={() => { setForm({ name: '', scopes: ['projects:read'] }); setCreated(null); }}>Neues Token</button></div>}

      {active.length > 0 && (
        <ul className="list tok-list">
          {active.map(t => (
            <li key={t.id}>
              <div className="tok-main">
                <b>{t.name}</b>
                <span className="muted small">{t.kind === 'oauth' ? 'claude.ai (OAuth)' : `${t.prefix}…`} · {t.scopes.map(scopeLabel).join(', ')}</span>
                <span className="muted small">erstellt {fmt(t.createdAt)}{t.lastUsedAt ? ` · zuletzt benutzt ${fmt(t.lastUsedAt)}` : ' · noch nie benutzt'}</span>
              </div>
              <button className="danger" onClick={() => { if (confirm(`„${t.name}“ widerrufen? Der Zugang funktioniert danach sofort nicht mehr.`)) void act(() => client.revokeToken(t.id)); }}>Widerrufen</button>
            </li>
          ))}
        </ul>
      )}
      {revoked.length > 0 && <>
        <p className="muted small">Widerrufen:</p>
        <ul className="list tok-list old">
          {revoked.map(t => (
            <li key={t.id}>
              <div className="tok-main"><s>{t.name}</s><span className="muted small">widerrufen {fmt(t.revokedAt)}</span></div>
              <button onClick={() => void act(() => client.deleteToken(t.id))}>Entfernen</button>
            </li>
          ))}
        </ul>
      </>}
    </div>
  );
}
