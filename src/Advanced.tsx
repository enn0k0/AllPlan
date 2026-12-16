/**
 * Progressive Offenlegung: Jedes Formular zeigt standardmäßig die einfache Ansicht; selten genutzte Felder stehen
 * am Ende im einklappbaren Abschnitt „Erweitert“. Ob er offen ist, merkt sich der Browser je Formulartyp.
 */
import { ReactNode, useState } from 'react';

const ADV_KEY = 'allplan:advanced';

/** Gemerkter Zustand (offen/zu) je Formulartyp; ohne Speicher (privates Fenster usw.) immer zu. */
export function readAdvanced(form: string): boolean {
  try {
    const m = JSON.parse(localStorage.getItem(ADV_KEY) ?? '{}') as Record<string, unknown>;
    return m?.[form] === true;
  } catch { return false; }
}

export function writeAdvanced(form: string, open: boolean) {
  try {
    const m = JSON.parse(localStorage.getItem(ADV_KEY) ?? '{}') as Record<string, unknown>;
    const next = { ...(m && typeof m === 'object' && !Array.isArray(m) ? m : {}), [form]: open };
    if (!open) delete next[form];
    localStorage.setItem(ADV_KEY, JSON.stringify(next));
  } catch { /* ignorieren */ }
}

/**
 * Einklappbarer Abschnitt „Erweitert“ am Ende eines Formulars: die einfache Ansicht ist Standard, selten genutzte
 * Felder stehen hier. Offen/zu wird je Formulartyp (`form`, z. B. 'goal') im Browser gemerkt. `summary` zeigt im
 * eingeklappten Zustand, was darin gesetzt ist (damit nichts Verstecktes übersehen wird).
 */
export function Advanced({ form, summary, label = 'Erweitert', children }: {
  form: string; summary?: (string | false | null | undefined)[]; label?: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readAdvanced(form));
  const s = (summary ?? []).filter(Boolean).join(' · ');
  return (
    <details className="extras advanced" data-form={form} open={open}
      onToggle={e => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) { setOpen(o); writeAdvanced(form, o); } }}>
      <summary>{label}{s && !open && <span className="muted small"> · {s}</span>}</summary>
      {children}
    </details>
  );
}
