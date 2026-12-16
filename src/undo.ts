import { MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Data } from './types';
import type { ProjectUndo } from './projects/store';

export const MAX_UNDO = 50;
/** Schnelle Folgeänderungen desselben Felds (z. B. Tippen in einem Zahlenfeld) bilden einen Schritt. */
export const COALESCE_MS = 1500;

/** Hängt einen Stand an den Verlauf an und behält höchstens `max` Einträge. */
export function pushHistory<T>(h: T[], item: T, max = MAX_UNDO): T[] {
  return [...h, item].slice(-max);
}

/** Liegt der Fokus in einem Eingabefeld? Dann gehört Strg+Z dem Feld. */
export function isTypingTarget(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

/**
 * Ein Schritt im gemeinsamen Rückgängig-Verlauf: der Planer-Stand vorher (`data`) und/oder Änderungen an Projekten
 * (`projects`, siehe ProjectStore.onUndoable). Was in derselben Nutzeraktion passiert (z. B. Block verlängern und
 * dadurch die Schätzung der Projektaufgabe erhöhen), ist ein Schritt.
 */
export interface UndoEntry {
  data?: Data;
  projects: ProjectUndo[];
}

/**
 * Verlauf ohne React (testbar). Änderungen, die im selben Durchlauf (vor dem nächsten Microtask) gemeldet werden,
 * landen im selben Schritt.
 */
export class UndoHistory {
  entries: UndoEntry[] = [];
  private open = false;

  // queueMicrotask nicht als Methode aufrufen (im Browser „Illegal invocation“)
  constructor(private defer: (fn: () => void) => void = fn => queueMicrotask(fn), private max = MAX_UNDO) {}

  private push(e: UndoEntry) {
    this.entries = pushHistory(this.entries, e, this.max);
    this.open = true;
    this.defer(() => { this.open = false; });
  }

  /** Nutzeränderung am Planer: prev = Stand vorher. */
  addData(prev: Data) {
    const top = this.entries[this.entries.length - 1];
    if (this.open && top) { if (!top.data) top.data = prev; return; }
    this.push({ data: prev, projects: [] });
  }

  /** Nutzeränderung an Projekten. */
  addProjects(u: ProjectUndo) {
    const top = this.entries[this.entries.length - 1];
    if (this.open && top) { top.projects.push(u); return; }
    const last = top && !top.data && top.projects.length === 1 ? top.projects[0] : null;
    if (last && last.key === u.key && u.at - last.at < COALESCE_MS && !/create|delete|:status|,status/.test(u.key)) {
      top!.projects[0] = { ...last, at: u.at }; // älteren Stand behalten
      return;
    }
    this.push({ data: undefined, projects: [u] });
  }

  pop(): UndoEntry | undefined {
    const e = this.entries[this.entries.length - 1];
    if (!e) return undefined;
    this.entries = this.entries.slice(0, -1);
    this.open = false;
    return e;
  }

  get size() { return this.entries.length; }
}

/**
 * Rückgängig-Verlauf: `update` merkt sich den vorherigen Stand (nur Nutzeränderungen, nicht das automatische
 * Neuplanen), `recordProjects` Änderungen an Projekten. `undo` stellt den letzten Schritt wieder her (Planer-Stand
 * zurück und neu planen; Projekte über inverse Änderungen, die wie normale Änderungen zum Server gehen).
 * Strg/Cmd+Z löst `undo` aus, außer in Eingabefeldern.
 */
export function useUndo(dataRef: MutableRefObject<Data>, setData: (d: Data) => void, plan: (d: Data) => Data,
  projectsRef?: MutableRefObject<{ undo(u: ProjectUndo): void } | null>) {
  const hist = useRef<UndoHistory | null>(null);
  hist.current ??= new UndoHistory();
  const [size, setSize] = useState(0);

  const update = useCallback((fn: (d: Data) => Data) => {
    const prev = dataRef.current;
    const changed = fn(prev);
    if (changed === prev) return;
    const next = plan(changed);
    hist.current!.addData(prev);
    setSize(hist.current!.size);
    dataRef.current = next;
    setData(next);
  }, [dataRef, setData, plan]);

  const recordProjects = useCallback((u: ProjectUndo) => {
    hist.current!.addProjects(u);
    setSize(hist.current!.size);
  }, []);

  const undo = useCallback(() => {
    const e = hist.current!.pop();
    setSize(hist.current!.size);
    if (!e) return;
    for (const u of [...e.projects].reverse()) projectsRef?.current?.undo(u);
    if (e.data) {
      const next = plan(e.data);
      dataRef.current = next;
      setData(next);
    }
  }, [dataRef, setData, plan, projectsRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  return { update, undo, recordProjects, canUndo: size > 0 };
}
