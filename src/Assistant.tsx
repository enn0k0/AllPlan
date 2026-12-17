import { ReactNode, useEffect, useMemo, useState } from 'react';
import { absenceLine, agendaTime, briefingText, buildBriefing, deadlineLabel, notifyBriefingOnce } from './briefing';
import { applyQuick, describeQuick, parseQuick } from './quickadd';
import { formatAmount, reviewGoals, suggestions } from './review';
import { effectiveTarget, goalProgress, Issue } from './scheduler';
import { sampleData } from './store';
import { goalFocusMinutes } from './focus';
import { fmtDuration, Now, weekStartOf } from './time';
import { Data, Place } from './types';
import { enrichQuick, suggestIndex, suggestTitles } from './suggest';
import { SuggestField } from './Suggest';
import { assignedCalendar } from './appleCalendars';
import { displayColor } from './theme';

type Update = (fn: (d: Data) => Data) => void;

const EXAMPLES = ['Zahnarzt Do 14 Uhr 1h', 'jeden Mo und Mi 18-19 Uhr Chor', 'Sport 3x pro Woche abends 60min', 'Bericht bis Fr 2h wichtig'];

function QuickAdd({ now, update, places, data }: { now: Now; update: Update; places: Place[]; data: Data }) {
  const [text, setText] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  // Vorschläge beim Tippen (frühere Titel); bekannter Titel übernimmt Ort, Kalender, Erinnerungen, Fahrzeit
  const idx = useMemo(() => suggestIndex(data, now.date), [data, now.date]);
  // Bekannte Orte: „Uni morgen 13–18“ wird zum Zeitfenster
  const parsed = useMemo(() => parseQuick(text, now, places), [text, now, places]);
  const enriched = useMemo(() => (parsed ? enrichQuick(idx, parsed, {
    calendar: id => assignedCalendar(data, id)?.name,
    place: id => places.find(p => p.id === id)?.name,
  }) : null), [parsed, idx, data, places]);
  const result = enriched?.result ?? null;
  const submit = () => {
    if (!result) return;
    update(d => applyQuick(d, result));
    setAdded(describeQuick(result));
    setText('');
  };
  return (
    <div className="quick">
      <form onSubmit={e => { e.preventDefault(); submit(); }} className="quick-row">
        <SuggestField
          className="quick-suggest"
          value={text}
          onChange={v => { setText(v); setAdded(null); }}
          placeholder="Schnelleingabe, z. B. „Zahnarzt Do 14 Uhr“"
          aria-label="Schnelleingabe"
          enterKeyHint="done"
          suggestions={q => suggestTitles(idx, q, { kinds: ['event', 'external', 'task', 'goal', 'project'] })}
          // Titel übernehmen und weitertippen (z. B. „ Do 14 Uhr“)
          onPick={s => { setText(`${s.title} `); setAdded(null); }}
        />
        <button type="submit" className="primary" disabled={!result} aria-label="Übernehmen">＋</button>
      </form>
      {text.trim() ? (
        result
          ? <button type="button" className={`quick-preview k-${result.kind}`} onClick={submit} title="Klicken oder Enter zum Übernehmen">{describeQuick(result)}{enriched?.carried ? ` · wie zuletzt: ${enriched.carried}` : ''}</button>
          : <p className="muted small quick-hint">Noch nicht verstanden. Beispiele: {EXAMPLES.map(x => `„${x}“`).join(', ')}</p>
      ) : added ? <p className="small quick-ok">✓ Hinzugefügt – {added}</p> : null}
    </div>
  );
}

function Briefing({ data, now, issues, notify }: { data: Data; now: Now; issues: Issue[]; notify: string }) {
  const b = useMemo(() => buildBriefing(data, now, issues), [data, now, issues]);
  const empty = !data.goals.length && !data.events.length && !data.tasks.length;

  // Einmal pro Tag eine Benachrichtigung mit dem Briefing
  const text = briefingText(b, now.date);
  useEffect(() => {
    if (notify === 'granted' && !empty) notifyBriefingOnce(now.date, `AllPlan – ${b.greeting}`, text);
  }, [now.date, notify, empty, b.greeting, text]);

  const summary = [
    b.eventCount === 1 ? '1 Termin' : b.eventCount ? `${b.eventCount} Termine` : 'Keine Termine',
    b.blockCount === 1 ? '1 geplanter Block' : b.blockCount ? `${b.blockCount} geplante Blöcke` : 'keine geplanten Blöcke',
  ].join(', ');

  return (
    <div className="card briefing">
      <p className="greet"><b>{b.greeting}!</b> <span className="muted">{summary} heute.</span></p>
      {b.absence && <p className="small brief-line absence-line">{absenceLine(b.absence, now.date)}</p>}
      {b.agenda.length ? (
        <ul className="agenda">
          {b.agenda.slice(0, 8).map((x, i) => (
            <li key={x.key} className={i === 0 ? 'next' : ''}>
              <i style={{ background: x.color }} />
              <span className="t">{agendaTime(x)}</span>
              <span>{x.title}{i === 0 && !x.allDay && x.start <= now.min ? ' · läuft' : ''}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted small">Für heute ist nichts mehr geplant.</p>}
      {b.deadlines.length > 0 && (
        <p className="small brief-line">
          <span className="muted">Deadlines:</span>{' '}
          {b.deadlines.map((t, i) => (
            <span key={t.id} className={t.deadline! < now.date ? 'late' : ''}>
              {i > 0 && ', '}{t.title} ({deadlineLabel(t, now.date)})
            </span>
          ))}
        </p>
      )}
      {b.warnings > 0 && <p className="small brief-line warnline">⚠ {b.warnings === 1 ? '1 Warnung' : `${b.warnings} Warnungen`} im Plan – siehe Hinweise.</p>}
    </div>
  );
}

function Review({ data, now, update }: { data: Data; now: Now; update: Update }) {
  const cur = weekStartOf(now.date);
  const rows = useMemo(() => reviewGoals(data, cur), [data, cur]);
  const tips = useMemo(() => suggestions(data, cur), [data, cur]);
  if (!rows.some(r => r.hasData)) return null;
  return (
    <>
      <h3>Rückblick letzte Woche</h3>
      <ul className="review">
        {rows.filter(r => r.hasData).map(r => (
          <li key={r.goal.id}>
            <i style={{ background: displayColor(data.settings, r.goal.color) }} />
            <span className="rt">{r.goal.title}</span>
            <span className={r.met ? 'ok' : 'muted'}>{formatAmount(r.goal, Math.round(r.done * 100) / 100)} / {formatAmount(r.goal, r.target)} {r.met ? '✓' : ''}</span>
            {r.streak >= 2 && <span className="streak" title="Wochen in Folge erreicht">🔥 {r.streak}</span>}
          </li>
        ))}
      </ul>
      {tips.map(t => (
        <div key={t.goalId + t.kind} className={`tip ${t.kind}`}>
          <span>{t.text}</span>
          {t.kind === 'reduce' && (
            <button onClick={() => update(d => ({ ...d, goals: d.goals.map(g => (g.id === t.goalId ? { ...g, target: t.to } : g)) }))}>
              Ziel ändern
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function Assistant({ data, ws, now, issues, update, notify, onNotify, extra }: {
  data: Data; ws: string; now: Now; issues: Issue[]; update: Update; notify: string; onNotify: () => void;
  /** Zusätzliche Hinweise (z. B. Projekte), unter dem Briefing */
  extra?: ReactNode;
}) {
  const empty = !data.goals.length && !data.events.length && !data.tasks.length;
  const wb = data.blocks.filter(b => b.weekStart === ws);

  return (
    <div className="panel">
      <QuickAdd now={now} update={update} places={data.places ?? []} data={data} />

      {empty ? (
        <div className="card">
          <p><b>Willkommen!</b> Lege feste <i>Termine</i>, <i>Wochenziele</i> (z. B. 3× Sport, 3 h Projekt) und <i>Aufgaben</i> an –
            am schnellsten über das Eingabefeld oben. Der Assistent verteilt alles automatisch in deine freie Zeit – ohne Überschneidungen.</p>
          <button className="primary" onClick={() => update(() => sampleData())}>Beispieldaten laden</button>
        </div>
      ) : <Briefing data={data} now={now} issues={issues} notify={notify} />}
      {extra}

      {data.goals.length > 0 && <h3>Wochenziele</h3>}
      {data.goals.map(g => {
        // Ziele „in der Fokuszeit“: geleistete Fokus-Minuten an ihren Aufgaben (keine eigenen Blöcke)
        const p = g.inFocus ? { done: goalFocusMinutes(data, g.id, ws, now) / (g.kind === 'hours' ? 60 : Math.max(1, g.sessionMinutes)), planned: 0, target: effectiveTarget(data, g, ws) }
          : goalProgress(g, wb, effectiveTarget(data, g, ws));
        const unit = (v: number) => (g.kind === 'hours' ? fmtDuration(v * 60) : `${v}×`);
        return (
          <div key={g.id} className="goal">
            <div className="goal-row"><span>{g.title}</span><span className="muted">{unit(p.done)} / {unit(p.target)}</span></div>
            <div className="bar">
              <div style={{ width: `${Math.min(100, (p.done / p.target) * 100)}%`, background: displayColor(data.settings, g.color) }} />
              <div style={{ width: `${Math.min(100, (p.planned / p.target) * 100)}%`, background: displayColor(data.settings, g.color), opacity: 0.35 }} />
            </div>
          </div>
        );
      })}

      <Review data={data} now={now} update={update} />

      <h3>Hinweise</h3>
      {issues.length ? (
        <ul className="issues">{issues.map((i, k) => (
          <li key={k} className={i.level}>{i.text}
            {i.actions?.map(a => <button key={a.label} className="issue-action" onClick={() => update(d => a.apply(d, now))}>{a.label}</button>)}
          </li>
        ))}</ul>
      ) : <p className="muted">Alles im Plan – keine Konflikte.</p>}

      <div className="row">
        <button onClick={onNotify} disabled={notify !== 'default'}>
          {notify === 'granted' ? '🔔 Erinnerungen aktiv' : notify === 'denied' ? 'Erinnerungen blockiert' : notify === 'unsupported' ? 'Keine Browser-Erinnerungen' : '🔔 Erinnerungen aktivieren'}
        </button>
      </div>
    </div>
  );
}
