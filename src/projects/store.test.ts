import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../sync';
import { memoryKV } from './kv';
import { ApiClient, backoffDelay, ProjectStore } from './store';

type Row = Record<string, unknown> & { id: string; version: number; deleted?: boolean };

/** Kleiner Nachbau der Server-Routen /api/projects/batch und /changes (feldweise, ohne Zeitvergleich). */
function fakeServer() {
  let seq = 0;
  const rows = { project: new Map<string, Row>(), item: new Map<string, Row>() };
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let fail: null | (() => Error) = null;
  let resetNext = false;
  const client: ApiClient & { url: string; loggedIn: boolean } = {
    url: 'https://srv.example',
    loggedIn: true,
    getState() { return { serverUrl: client.url }; },
    async request<R>(method: string, path: string, body?: unknown): Promise<R> {
      calls.push({ method, path, body });
      if (fail) throw fail();
      if (path === '/api/projects/batch') {
        const ops = (body as { ops: Record<string, unknown>[] }).ops;
        seq++;
        const results = ops.map(op => {
          const type = op.type as 'project' | 'item';
          const id = String(op.id);
          const cur = rows[type].get(id);
          if (type === 'item' && !op.delete) {
            const pid = (op.set as Record<string, unknown>)?.projectId ?? cur?.projectId;
            const p = rows.project.get(String(pid));
            if (!p || p.deleted) return { type, id, ok: false, error: 'Projekt fehlt', row: cur ?? null };
          }
          if (op.delete) {
            const r = { ...(cur ?? { id }), id, deleted: true, version: seq };
            rows[type].set(id, r as Row);
            if (type === 'project') for (const [k, v] of rows.item) if (v.projectId === id) rows.item.set(k, { ...v, deleted: true, version: seq });
            return { type, id, ok: true, row: r };
          }
          if (cur?.deleted && !op.restore) return { type, id, ok: false, error: 'gelöscht', row: cur };
          const r = { ...(cur ?? {}), ...(op.set as object), id, version: seq, deleted: false } as Row;
          rows[type].set(id, r);
          return { type, id, ok: true, row: r };
        });
        return { seq, results } as R;
      }
      if (path.startsWith('/api/projects/changes')) {
        const since = Number(new URL(`http://x${path}`).searchParams.get('since'));
        const reset = resetNext;
        resetNext = false;
        const pick = (m: Map<string, Row>) => [...m.values()].filter(r => (reset ? !r.deleted : r.version > since && !(since === 0 && r.deleted)));
        return { next: seq, more: false, reset, projects: pick(rows.project), items: pick(rows.item) } as R;
      }
      throw new Error(`unbekannt: ${path}`);
    },
  };
  return { client, rows, calls, setFail: (f: null | (() => Error)) => { fail = f; }, reset: () => { resetNext = true; }, bump: () => ++seq };
}

const timers = () => {
  const list: { fn: () => void; ms: number }[] = [];
  return {
    list,
    setTimer: (fn: () => void, ms: number) => { const t = { fn, ms }; list.push(t); return t; },
    clearTimer: (h: unknown) => { const i = list.indexOf(h as never); if (i >= 0) list.splice(i, 1); },
  };
};

function make(srv = fakeServer(), kv = memoryKV()) {
  const t = timers();
  let now = 1_000_000;
  const store = new ProjectStore(srv.client, { kv, setTimer: t.setTimer, clearTimer: t.clearTimer, now: () => now, random: () => 0.5 });
  return { store, srv, t, kv, advance: (ms: number) => { now += ms; } };
}

describe('ProjectStore', () => {
  it('lokal ohne Anmeldung: Änderungen sammeln sich und werden beim ersten Anmelden hochgeladen', async () => {
    const srv = fakeServer();
    srv.client.loggedIn = false;
    const { store } = make(srv);
    await store.load();
    const p = store.createProject({ name: 'Haushalt' });
    const a = store.createItem({ projectId: p, title: 'Fenster putzen', estimate: 60 });
    store.updateItem(a, { title: 'Fenster putzen!' });
    expect(store.state.pending).toHaveLength(2);
    expect(store.getSnapshot().ready).toBe(true);
    expect(store.getSnapshot().status).toBe('local');
    await store.sync();
    expect(srv.calls).toHaveLength(0);

    srv.client.loggedIn = true;
    await store.sync(true);
    expect(store.state.pending).toHaveLength(0);
    expect(srv.rows.item.get(a)?.title).toBe('Fenster putzen!');
    expect(srv.rows.item.get(a)?.estimate).toBe(60);
    const batch = srv.calls.find(c => c.path === '/api/projects/batch')!.body as { ops: { type: string; base: number }[] };
    expect(batch.ops.map(o => o.type)).toEqual(['project', 'item']);
    expect(batch.ops.every(o => o.base === 0)).toBe(true);
    expect(store.getSnapshot().ready).toBe(true);
    expect(store.getSnapshot().items[0].version).toBeGreaterThan(0);
  });

  it('mehrere Änderungen desselben Felds überschreiben sich; base bleibt die Serverversion', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    const a = store.createItem({ projectId: p, title: 'A' });
    await store.sync(true);
    const v = store.item(a)!.version;
    store.updateItem(a, { priority: 1 });
    store.updateItem(a, { priority: 3, title: 'B' });
    expect(store.state.pending).toHaveLength(1);
    expect(store.state.pending[0]).toMatchObject({ base: v, set: { priority: 3, title: 'B' } });
    await store.sync(true);
    expect(srv.rows.item.get(a)).toMatchObject({ priority: 3, title: 'B' });
  });

  it('übernimmt Änderungen anderer Geräte per Delta und Grabsteine', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    const a = store.createItem({ projectId: p, title: 'A' });
    await store.sync(true);
    // anderes Gerät ändert und löscht
    const seq = srv.bump();
    srv.rows.item.set(a, { ...srv.rows.item.get(a)!, title: 'von B', version: seq });
    srv.rows.item.set('x', { id: 'x', projectId: p, title: 'neu', version: seq, deleted: false, status: 'todo', sort: 0, parentId: null } as never);
    await store.sync(true);
    expect(store.item(a)?.title).toBe('von B');
    expect(store.item('x')?.title).toBe('neu');
    const seq2 = srv.bump();
    srv.rows.item.set('x', { id: 'x', projectId: p, deleted: true, version: seq2 });
    await store.sync(true);
    expect(store.item('x')).toBeUndefined();
    const last = srv.calls.filter(c => c.path.startsWith('/api/projects/changes')).at(-1)!;
    expect(last.path).toContain(`since=${seq}`);
  });

  it('reset:true ersetzt den lokalen Serverstand vollständig', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    store.createItem({ projectId: p, title: 'A' });
    await store.sync(true);
    // Serverseitig verschwindet alles (z. B. Grabsteine zu alt) und ein neues Projekt erscheint
    srv.rows.item.clear();
    srv.rows.project.clear();
    const s = srv.bump();
    srv.rows.project.set('q', { id: 'q', name: 'Neu', version: s, columns: [], sort: 0, archived: false } as never);
    srv.reset();
    await store.sync(true);
    expect(store.getSnapshot().projects.map(x => x.id)).toEqual(['q']);
    expect(store.getSnapshot().items).toHaveLength(0);
  });

  it('abgelehnte Operation (ok:false) wird verworfen, Fehlertext erscheint', async () => {
    const { store } = make();
    store.createItem({ projectId: 'fehlt', title: 'Waise' });
    expect(store.state.pending).toHaveLength(1);
    await store.sync(true);
    expect(store.state.pending).toHaveLength(0);
    expect(store.getSnapshot().error).toContain('Projekt fehlt');
  });

  it('Löschen einer nie hochgeladenen Zeile erzeugt keine Operation; Projekt löschen nimmt Aufgaben mit', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    const a = store.createItem({ projectId: p, title: 'A' });
    store.deleteItem(a);
    expect(store.state.pending).toHaveLength(1);
    await store.sync(true);
    const q = store.createItem({ projectId: p, title: 'B' });
    await store.sync(true);
    store.deleteProject(p);
    expect(store.getSnapshot().items).toHaveLength(0);
    await store.sync(true);
    expect(srv.rows.project.get(p)?.deleted).toBe(true);
    expect(srv.rows.item.get(q)?.deleted).toBe(true);
  });

  it('Netzfehler: exponentielles Warten, kein enger Wiederholungsversuch; danach Erfolg', async () => {
    const { store, srv, t, advance } = make();
    store.createProject({ name: 'P' });
    t.list.length = 0;
    srv.setFail(() => new NetworkError('weg'));
    await store.sync(true);
    expect(store.getSnapshot().status).toBe('offline');
    expect(store.failures).toBe(1);
    const first = t.list.find(x => x.ms >= 1000)!;
    expect(first.ms).toBe(2000);
    // Automatischer Versuch vor Ablauf der Wartezeit wird nur verschoben
    const before = srv.calls.length;
    await store.sync();
    expect(srv.calls.length).toBe(before);
    await store.sync(true);
    expect(store.failures).toBe(2);
    expect(Math.max(...t.list.map(x => x.ms))).toBe(4000);
    srv.setFail(null);
    advance(5000);
    await store.sync();
    expect(store.failures).toBe(0);
    expect(store.state.pending).toHaveLength(0);
    expect(store.getSnapshot().status).toBe('synced');
  });

  it('backoffDelay wächst bis zur Obergrenze', () => {
    const r = () => 0.5;
    expect([1, 2, 3, 4].map(n => backoffDelay(n, 2000, 300_000, r))).toEqual([2000, 4000, 8000, 16000]);
    expect(backoffDelay(30, 2000, 300_000, r)).toBe(300_000);
    expect(backoffDelay(1, 2000, 300_000, () => 0)).toBe(1500);
  });

  it('401: kein erneuter Versuch', async () => {
    const { store, srv, t } = make();
    store.createProject({ name: 'P' });
    t.list.length = 0;
    srv.setFail(() => new ApiError(401, 'nein'));
    await store.sync(true);
    expect(t.list.filter(x => x.ms > 200)).toHaveLength(0);
    expect(store.getSnapshot().status).toBe('error');
  });

  it('Änderung während des Hochladens bleibt ausstehend (mit neuer base)', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    await store.sync(true);
    const orig = srv.client.request.bind(srv.client);
    srv.client.request = async <R,>(m: string, path: string, body?: unknown): Promise<R> => {
      if (path === '/api/projects/batch') store.updateProject(p, { name: 'später' });
      return orig<R>(m, path, body);
    };
    store.updateProject(p, { name: 'zuerst' });
    await store.sync(true);
    expect(store.state.pending).toHaveLength(1);
    expect(store.state.pending[0].base).toBe(srv.rows.project.get(p)!.version);
    expect(store.project(p)?.name).toBe('später');
  });

  it('400 ops[i]: kaputte Operation wird verworfen, der Rest geht durch', async () => {
    const { store, srv } = make();
    const p = store.createProject({ name: 'P' });
    store.createProject({ name: 'Q' });
    const orig = srv.client.request.bind(srv.client);
    let n = 0;
    srv.client.request = async <R,>(m: string, path: string, body?: unknown): Promise<R> => {
      if (path === '/api/projects/batch' && n++ === 0) throw new ApiError(400, 'ops[0]: name ist zu lang');
      return orig<R>(m, path, body);
    };
    await store.sync(true);
    expect(srv.rows.project.has(p)).toBe(false);
    expect(srv.rows.project.size).toBe(1);
    expect(store.state.pending).toHaveLength(0);
  });

  it('anderer Server: alles wird als neu hochgeladen; Zustand bleibt nach Neuladen erhalten', async () => {
    const kv = memoryKV();
    const { store, srv } = make(fakeServer(), kv);
    const p = store.createProject({ name: 'P' });
    store.createItem({ projectId: p, title: 'A' });
    await store.sync(true);
    await store.flush();
    const srv2 = fakeServer();
    srv2.client.url = 'https://anders.example';
    const again = new ProjectStore(srv2.client, { kv, setTimer: () => 0, clearTimer: () => undefined });
    await again.load();
    expect(again.getSnapshot().projects).toHaveLength(1);
    await again.sync(true);
    expect(srv2.rows.project.has(p)).toBe(true);
    expect(srv2.rows.item.size).toBe(1);
    expect(srv.rows.project.has(p)).toBe(true);
  });

  it('Import: Zeilen werden mit base 0 eingereiht (Projekte vor Aufgaben, Eltern vor Kindern)', async () => {
    const { store, srv } = make();
    const r = store.importRows(
      [{ id: 'p1', name: 'Import', version: 9, columns: [{ id: 'todo', name: 'To do', done: false }, { id: 'done', name: 'Erledigt', done: true }] }],
      [{ id: 'c', projectId: 'p1', parentId: 'a', title: 'Kind', version: 3 }, { id: 'a', projectId: 'p1', title: 'Eltern', version: 2 }, { id: 'z', deleted: true }],
    );
    expect(r).toEqual({ projects: 1, items: 2 });
    expect(store.state.pending.map(o => o.id)).toEqual(['p1', 'a', 'c']);
    expect(store.state.pending.every(o => o.base === 0 && !('version' in (o.set ?? {})))).toBe(true);
    await store.sync(true);
    expect(srv.rows.item.get('c')?.parentId).toBe('a');
  });
});

describe('ProjectStore: Rückgängig', () => {
  const setup = async () => {
    const m = make();
    const steps: import('./store').ProjectUndo[] = [];
    m.store.onUndoable = u => steps.push(u);
    const p = m.store.createProject({ name: 'Umzug' });
    const a = m.store.createItem({ projectId: p, title: 'Kartons', estimate: 60 });
    const s = m.store.createItem({ projectId: p, parentId: a, title: 'Klebeband' });
    await m.store.sync(true);
    steps.length = 0;
    return { ...m, steps, p, a, s };
  };

  it('meldet je Änderung einen Schritt mit dem Stand vorher (nur geänderte Zeilen)', async () => {
    const { store, steps, a } = await setup();
    store.updateItem(a, { estimate: 90 });
    expect(steps).toHaveLength(1);
    expect(steps[0].rows).toHaveLength(1);
    expect(steps[0].rows[0]).toMatchObject({ type: 'item', id: a, before: { estimate: 60, title: 'Kartons' } });
    expect(steps[0].key).toBe(`item:${a}:estimate`);
    store.updateItem(a, { estimate: 90 }); // ohne Wirkung: kein Schritt
    expect(steps).toHaveLength(1);
  });

  it('Feld ändern (Schätzung, Erledigt) und zurück – auch auf dem Server', async () => {
    const { store, steps, srv, a } = await setup();
    store.updateItem(a, { estimate: 120, status: 'done' });
    await store.sync(true);
    expect(srv.rows.item.get(a)).toMatchObject({ estimate: 120, status: 'done' });
    store.undo(steps[0]);
    expect(store.item(a)).toMatchObject({ estimate: 60, status: 'todo' });
    expect(steps).toHaveLength(1); // Rückgängig selbst ist kein neuer Schritt
    await store.sync(true);
    expect(srv.rows.item.get(a)).toMatchObject({ estimate: 60, status: 'todo' });
  });

  it('Neu angelegt → gelöscht (Aufgabe und Projekt)', async () => {
    const { store, steps, srv, p } = await setup();
    const b = store.createItem({ projectId: p, title: 'Neu' });
    await store.sync(true);
    store.undo(steps[0]);
    expect(store.item(b)).toBeUndefined();
    await store.sync(true);
    expect(srv.rows.item.get(b)?.deleted).toBe(true);
    const q = store.createProject({ name: 'Neu' });
    store.undo(steps[1]);
    expect(store.project(q)).toBeUndefined();
    expect(store.state.pending.some(o => o.id === q)).toBe(false); // nie hochgeladen: einfach vergessen
  });

  it('Aufgabe gelöscht (mit Unteraufgabe, schon beim Server) → wiederhergestellt mit gleicher ID', async () => {
    const { store, steps, srv, a, s } = await setup();
    store.deleteItem(a);
    await store.sync(true);
    expect(srv.rows.item.get(a)?.deleted).toBe(true);
    expect(store.item(a)).toBeUndefined();
    store.undo(steps[0]);
    expect(store.item(a)?.title).toBe('Kartons');
    expect(store.item(s)?.parentId).toBe(a);
    const ops = store.state.pending;
    expect(ops.map(o => o.id)).toEqual([a, s]); // Hauptaufgabe vor Unteraufgabe
    expect(ops.every(o => o.restore)).toBe(true);
    await store.sync(true);
    expect(srv.rows.item.get(a)).toMatchObject({ deleted: false, title: 'Kartons', estimate: 60 });
    expect(srv.rows.item.get(s)).toMatchObject({ deleted: false, parentId: a });
    const batch = srv.calls.filter(c => c.path === '/api/projects/batch').at(-1)!.body as { ops: Record<string, unknown>[] };
    expect(batch.ops.every(o => o.restore === true)).toBe(true);
    expect(store.state.pending).toHaveLength(0);
  });

  it('Löschen noch nicht gesendet → Rückgängig ersetzt das Löschen', async () => {
    const { store, steps, srv, a } = await setup();
    store.deleteItem(a);
    store.undo(steps[0]);
    expect(store.item(a)?.title).toBe('Kartons');
    expect(store.state.pending.some(o => o.delete)).toBe(false);
    await store.sync(true);
    expect(srv.rows.item.get(a)?.deleted).toBe(false);
  });

  it('Projekt gelöscht → Projekt samt Aufgaben zurück (Projekt zuerst)', async () => {
    const { store, steps, srv, p, a, s } = await setup();
    store.deleteProject(p);
    await store.sync(true);
    expect(srv.rows.project.get(p)?.deleted).toBe(true);
    expect(store.getSnapshot().items).toHaveLength(0);
    store.undo(steps[0]);
    expect(store.state.pending.map(o => o.id)).toEqual([p, a, s]);
    await store.sync(true);
    expect(srv.rows.project.get(p)?.deleted).toBe(false);
    expect(store.getSnapshot().items.map(i => i.id).sort()).toEqual([a, s].sort());
    expect(srv.rows.item.get(s)?.deleted).toBe(false);
  });

  it('Verschieben (Spalte/Reihenfolge, mehrere Aufgaben) und Projektwechsel zurück', async () => {
    const { store, steps, p, a, s } = await setup();
    const q = store.createProject({ name: 'Anderes' });
    steps.length = 0;
    store.updateItem(a, { projectId: q });
    expect(store.item(s)?.projectId).toBe(q); // Unteraufgabe zieht mit
    expect(steps[0].rows.map(r => r.id).sort()).toEqual([a, s].sort());
    store.undo(steps[0]);
    expect(store.item(a)?.projectId).toBe(p);
    expect(store.item(s)?.projectId).toBe(p);
    store.updateProject(p, { name: 'Umzug 2027', archived: true });
    store.undo(steps[1]);
    expect(store.project(p)).toMatchObject({ name: 'Umzug', archived: false });
  });
});
