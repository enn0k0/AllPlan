/** Projekte/Aufgaben: REST-API, feldweises Zusammenführen, Grabsteine, Delta-Abgleich, Protokoll. */
import { describe, expect, it } from 'vitest';
import { ORIGIN, setupApp } from './helpers/app';
import { applyOps, delta } from '../src/projects/store';

type Row = Record<string, unknown> & { id: string; version: number };
interface BatchRes { seq: number; results: { id: string; ok: boolean; error?: string; row: Row | null }[] }

async function setup() {
  const t = setupApp();
  const token = await t.session();
  const batch = (ops: unknown[]) => t.j<BatchRes>('POST', '/api/projects/batch', { token, origin: ORIGIN, body: { ops } });
  const changes = (since = 0, limit?: number) =>
    t.j<{ next: number; more: boolean; reset: boolean; projects: Row[]; items: Row[] }>('GET', `/api/projects/changes?since=${since}${limit ? `&limit=${limit}` : ''}`, { token, origin: ORIGIN });
  const project = async (id = 'p1', set: Record<string, unknown> = {}) => (await batch([{ type: 'project', id, base: 0, set: { name: 'Projekt', ...set } }])).body.results[0];
  const item = async (id: string, set: Record<string, unknown> = {}) =>
    (await batch([{ type: 'item', id, base: 0, set: { projectId: 'p1', title: id, ...set } }])).body.results[0];
  return { ...t, token, batch, changes, project, item };
}

describe('Projekte: Zugriff', () => {
  it('ohne Sitzung 401; API-Token gilt nicht für die App-Routen', async () => {
    const t = await setup();
    expect((await t.j('GET', '/api/projects/changes', { origin: ORIGIN })).status).toBe(401);
    expect((await t.j('POST', '/api/projects/batch', { origin: ORIGIN, body: { ops: [] } })).status).toBe(401);
    const { token } = await t.apiToken(['projects:read', 'projects:write']);
    expect((await t.j('GET', '/api/projects/changes', { token, origin: ORIGIN })).status).toBe(401);
    expect((await t.j('GET', '/api/tokens', { token, origin: ORIGIN })).status).toBe(401);
  });

  it('fremder Ursprung → 403', async () => {
    const t = await setup();
    expect((await t.j('GET', '/api/projects/changes', { token: t.token, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('Projekte: anlegen, ändern, prüfen', () => {
  it('legt Projekt mit Standardspalten und Aufgabe mit Standardwerten an', async () => {
    const t = await setup();
    const p = await t.project();
    expect(p.ok).toBe(true);
    expect(p.row!.columns).toEqual([
      { id: 'ideas', name: 'Ideen', done: false }, { id: 'todo', name: 'To do', done: false },
      { id: 'doing', name: 'In Arbeit', done: false }, { id: 'done', name: 'Erledigt', done: true },
    ]);
    const i = await t.item('a1', { title: '  Einkaufen  ', tags: ['x', 'x', 'y'] });
    expect(i.ok).toBe(true);
    expect(i.row).toMatchObject({
      id: 'a1', projectId: 'p1', parentId: null, title: 'Einkaufen', status: 'todo', priority: 0, due: null, dueTime: null,
      estimate: null, noSchedule: false, tags: ['x', 'y'], notes: '', checklist: [], places: { preferred: [], excluded: [] },
      reminder: null, deleted: false,
    });
    expect(i.row!.version).toBeGreaterThan(p.row!.version);
    expect(i.row).not.toHaveProperty('meta');
  });

  it('400 bei kaputter Struktur (ganze Anfrage), Index im Fehlertext', async () => {
    const t = await setup();
    const cases: unknown[] = [
      [{ type: 'x', id: 'a', set: {} }],
      [{ type: 'item', id: 'a b', set: {} }],
      [{ type: 'item', id: 'a', set: { title: 5 } }],
      [{ type: 'item', id: 'a', set: { unknown: 1 } }],
      [{ type: 'item', id: 'a', set: { reminderId: 'x' } }],
      [{ type: 'item', id: 'a', set: { title: 'x'.repeat(501) } }],
      [{ type: 'item', id: 'a', set: { notes: 'ü'.repeat(10_001) } }],
      [{ type: 'item', id: 'a', set: { due: '2026-02-30' } }],
      [{ type: 'item', id: 'a', set: { priority: 4 } }],
      [{ type: 'item', id: 'a', set: { tags: Array(21).fill(0).map((_, i) => `t${i}`) } }],
      [{ type: 'item', id: 'a', set: { checklist: [{ id: 'c', text: 'x' }, { id: 'c', text: 'y' }] } }],
      [{ type: 'item', id: 'a', set: { places: { preferred: ['ok', 'nicht ok!'] } } }],
      [{ type: 'item', id: 'a', set: { title: 'a\u0000b' } }],
      [{ type: 'project', id: 'p', set: { columns: [{ id: 'a', name: 'A' }] } }],
      [{ type: 'project', id: 'p', set: { columns: [{ id: 'a', name: 'A', done: true }, { id: 'b', name: 'B', done: true }] } }],
      [{ type: 'project', id: 'p', set: { color: 'red' } }],
      [{ type: 'project', id: 'p', base: -1, set: { name: 'x' } }],
      [{ type: 'project', id: 'p', delete: true, set: { name: 'x' } }],
      [{ type: 'project', id: 'p', extra: 1, set: { name: 'x' } }],
      Array(201).fill({ type: 'project', id: 'p', set: { name: 'x' } }),
    ];
    for (const ops of cases) {
      const r = await t.batch(ops as unknown[]);
      expect(r.status, JSON.stringify(ops).slice(0, 100)).toBe(400);
    }
    const r = await t.batch([{ type: 'project', id: 'ok', set: { name: 'x' } }, { type: 'item', id: 'a', set: { priority: 'hoch' } }]);
    expect((r.body as unknown as { error: string }).error).toMatch(/^ops\[1\]/);
    // nichts geschrieben
    expect((await t.changes()).body.projects).toHaveLength(0);
    // ungültiges JSON / zu groß
    expect((await t.j('POST', '/api/projects/batch', { token: t.token, origin: ORIGIN, body: '{x' })).status).toBe(400);
    expect((await t.j('POST', '/api/projects/batch', { token: t.token, origin: ORIGIN, body: JSON.stringify({ ops: [], pad: 'x'.repeat(600_000) }) })).status).toBe(413);
  });

  it('Regeln je Operation: abgelehnte Operation hinterlässt nichts, die anderen gelten', async () => {
    const t = await setup();
    await t.project();
    const parentV = (await t.item('parent')).row!.version;
    await t.item('child', { parentId: 'parent' });
    await t.project('p2', { name: 'Zwei' });
    await t.batch([{ type: 'item', id: 'other', base: 0, set: { projectId: 'p2', title: 'anderes Projekt' } }]);
    const r = await t.batch([
      { type: 'item', id: 'n1', base: 0, set: { projectId: 'nope', title: 'x' } },
      { type: 'item', id: 'n2', base: 0, set: { projectId: 'p1', title: 'x', status: 'gibtsnicht' } },
      { type: 'item', id: 'n3', base: 0, set: { projectId: 'p1', title: 'x', parentId: 'child' } },
      { type: 'item', id: 'n4', base: 0, set: { projectId: 'p1', title: 'x', parentId: 'other' } },
      { type: 'item', id: 'n5', base: 0, set: { projectId: 'p1', title: 'x', parentId: 'n5' } },
      { type: 'item', id: 'n6', base: 0, set: { projectId: 'p1' } },
      { type: 'project', id: 'p3', base: 0, set: { color: '#ffffff' } },
      { type: 'item', id: 'parent', base: parentV, set: { parentId: 'other' } },
      { type: 'item', id: 'ok', base: 0, set: { projectId: 'p1', title: 'gültig', parentId: 'parent' } },
      { type: 'item', id: 'ghost', base: 0, delete: true },
    ]);
    expect(r.status).toBe(200);
    const res = r.body.results;
    expect(res.map(x => x.ok)).toEqual([false, false, false, false, false, false, false, false, true, false]);
    expect(res[0].error).toContain('Projekt nicht gefunden');
    expect(res[1].error).toContain('Unbekannte Spalte');
    expect(res[2].error).toContain('nur eine Ebene');
    expect(res[3].error).toContain('selben Projekt');
    expect(res[7].error).toMatch(/Projekt|Unteraufgabe/);
    expect(res[8].row).toMatchObject({ parentId: 'parent', status: 'todo' });
    // abgelehnte Aufgaben existieren nicht
    const all = (await t.changes()).body.items.map(i => i.id).sort();
    expect(all).toEqual(['child', 'ok', 'other', 'parent']);
  });

  it('Höchstzahl Aufgaben je Projekt und Projekte gesamt', async () => {
    const t = await setup();
    await t.project();
    const ins = t.db.raw.prepare("INSERT INTO items (id, project_id, title, status, created_at, updated_at, version) VALUES (?, 'p1', 't', 'todo', 0, 0, 1)");
    for (let i = 0; i < 2000; i++) ins.run(`bulk${i}`);
    const r = await t.item('too-many');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('2000');
    const pins = t.db.raw.prepare("INSERT INTO projects (id, name, columns, created_at, updated_at, version) VALUES (?, 'x', '[]', 0, 0, 1)");
    for (let i = 0; i < 199; i++) pins.run(`proj${i}`);
    expect((await t.project('p-last')).ok).toBe(false);
  });

  it('dueTime ohne due wird entfernt; Spalten entfernen verschiebt Aufgaben in die Standardspalte', async () => {
    const t = await setup();
    await t.project();
    const a = await t.item('a', { due: '2026-12-24', dueTime: 600, status: 'doing' });
    expect(a.row).toMatchObject({ due: '2026-12-24', dueTime: 600 });
    const b = await t.batch([{ type: 'item', id: 'a', base: a.row!.version, set: { due: null } }]);
    expect(b.body.results[0].row).toMatchObject({ due: null, dueTime: null });
    const p = (await t.changes()).body.projects[0];
    const r = await t.batch([{ type: 'project', id: 'p1', base: p.version, set: { columns: [{ id: 'todo', name: 'Offen' }, { id: 'fertig', name: 'Fertig', done: true }] } }]);
    expect(r.body.results[0].ok).toBe(true);
    const it2 = (await t.changes()).body.items.find(i => i.id === 'a')!;
    expect(it2.status).toBe('todo');
  });

  it('Projektwechsel nimmt Unteraufgaben mit; Spalte passt sich an', async () => {
    const t = await setup();
    await t.project();
    await t.project('p2', { name: 'Zwei', columns: [{ id: 'neu', name: 'Neu' }, { id: 'ok', name: 'OK', done: true }] });
    const parent = await t.item('parent');
    await t.item('child', { parentId: 'parent', status: 'doing' });
    const r = await t.batch([{ type: 'item', id: 'parent', base: parent.row!.version, set: { projectId: 'p2' } }]);
    expect(r.body.results[0].row).toMatchObject({ projectId: 'p2', status: 'neu' });
    const child = (await t.changes()).body.items.find(i => i.id === 'child')!;
    expect(child).toMatchObject({ projectId: 'p2', status: 'neu', parentId: 'parent' });
  });

  it('remindersList ist eindeutig', async () => {
    const t = await setup();
    await t.project('p1', { remindersList: 'Einkauf' });
    expect((await t.project('p2', { remindersList: ' einkauf ' })).ok).toBe(false);
  });
});

describe('Feldweises Zusammenführen', () => {
  it('goalId (Aufgabe) und Standard-Ziel (Projekt): feldweise wie alle Felder, prüfen, im Delta', async () => {
    const t = await setup();
    const p = await t.project('p1', { goalId: 'ziel-1' });
    expect(p.row).toMatchObject({ goalId: 'ziel-1' });
    const base = (await t.item('a')).row!.version;
    expect((await t.item('x')).row).toMatchObject({ goalId: null });
    // Gerät A ordnet ein Ziel zu, Gerät B ändert gleichzeitig den Titel: beides bleibt
    await t.batch([{ type: 'item', id: 'a', base, set: { goalId: 'ziel-2' } }]);
    const r = await t.batch([{ type: 'item', id: 'a', base, set: { title: 'Kapitel 2' } }]);
    expect(r.body.results[0].row).toMatchObject({ title: 'Kapitel 2', goalId: 'ziel-2' });
    // gleiches Feld: die jüngere Änderung gewinnt; '' = ausdrücklich kein Ziel
    const now = t.now();
    await t.batch([{ type: 'item', id: 'a', base, at: now - 60_000, set: { goalId: 'alt' } }]);
    const v = (await t.changes()).body.items.find(i => i.id === 'a')!;
    expect(v.goalId).toBe('ziel-2');
    expect((await t.batch([{ type: 'item', id: 'a', base: v.version, set: { goalId: '' } }])).body.results[0].row).toMatchObject({ goalId: '' });
    // Prüfung: Text bis 64 Zeichen, keine Steuerzeichen
    const bad = await t.batch([
      { type: 'item', id: 'a', base: v.version, set: { goalId: 'x'.repeat(65) } },
      { type: 'item', id: 'a', base: v.version, set: { goalId: 5 } },
      { type: 'project', id: 'p1', base: 0, set: { goalId: 'a\u0000' } },
    ]);
    expect(bad.status === 400 || bad.body.results.every(x => !x.ok)).toBe(true);
    expect((t.db.raw.prepare("SELECT goal_id FROM items WHERE id = 'a'").get() as { goal_id: string }).goal_id).toBe('');
  });

  it('verschiedene Felder gleichzeitig: beide Änderungen bleiben', async () => {
    const t = await setup();
    await t.project();
    const base = (await t.item('a')).row!.version;
    const r1 = await t.batch([{ type: 'item', id: 'a', base, set: { title: 'Gerät A' } }]);
    const r2 = await t.batch([{ type: 'item', id: 'a', base, set: { priority: 3 } }]);
    expect(r1.body.results[0].ok && r2.body.results[0].ok).toBe(true);
    expect(r2.body.results[0].row).toMatchObject({ title: 'Gerät A', priority: 3 });
  });

  it('gleiches Feld: jüngere Änderung (at) gewinnt, ältere Offline-Änderung verliert', async () => {
    const t = await setup();
    await t.project();
    const base = (await t.item('a')).row!.version;
    const now = t.now();
    await t.batch([{ type: 'item', id: 'a', base, at: now - 1000, set: { title: 'neu (A)' } }]);
    // B war offline, hat früher geändert → verliert
    const late = await t.batch([{ type: 'item', id: 'a', base, at: now - 60_000, set: { title: 'alt (B)', estimate: 30 } }]);
    expect(late.body.results[0].row).toMatchObject({ title: 'neu (A)', estimate: 30 });
    // C hat später geändert → gewinnt; Zeitpunkte in der Zukunft werden auf „jetzt“ begrenzt
    const c = await t.batch([{ type: 'item', id: 'a', base, at: now + 3_600_000, set: { title: 'C' } }]);
    expect(c.body.results[0].row).toMatchObject({ title: 'C' });
    // ohne Konflikt (base aktuell) gilt immer der Client
    const v = c.body.results[0].row!.version;
    const d = await t.batch([{ type: 'item', id: 'a', base: v, at: 1, set: { title: 'D' } }]);
    expect(d.body.results[0].row).toMatchObject({ title: 'D' });
  });

  it('gleichzeitiges Schreiben zwischen Lesen und Schreiben → Wiederholung, nichts geht verloren', async () => {
    const t = await setup();
    await t.project();
    const v0 = (await t.item('a')).row!.version;
    const db = t.env.DB;
    const orig = db.batch.bind(db);
    let interfered = false;
    db.batch = async stmts => {
      if (!interfered) {
        interfered = true;
        // anderer Schreiber kommt dazwischen (ändert Priorität über die Store-Funktion)
        await applyOps({ ...db, batch: orig }, [{ type: 'item', id: 'a', base: v0, set: { priority: 2 } }], { source: 'claude', actor: 'x', now: t.now() });
      }
      return orig(stmts);
    };
    const r = await t.batch([{ type: 'item', id: 'a', base: v0, set: { title: 'nach Konflikt' } }]);
    db.batch = orig;
    expect(r.body.results[0].ok).toBe(true);
    expect(r.body.results[0].row).toMatchObject({ title: 'nach Konflikt', priority: 2 });
  });
});

describe('Löschen und Delta', () => {
  it('Grabsteine: Delta liefert sie, since=0 nicht; Änderungen an Gelöschtem werden abgelehnt', async () => {
    const t = await setup();
    await t.project();
    await t.item('a');
    await t.item('b', { parentId: 'a' });
    await t.item('c');
    const s1 = (await t.changes()).body.next;
    const del = await t.batch([{ type: 'item', id: 'a', base: 0, delete: true }]);
    expect(del.body.results[0].row).toMatchObject({ id: 'a', deleted: true, projectId: 'p1' });
    const d = (await t.changes(s1)).body;
    expect(d.items.map(i => [i.id, i.deleted]).sort()).toEqual([['a', true], ['b', true]]);
    expect(d.items[0]).not.toHaveProperty('title');
    expect((await t.changes()).body.items.map(i => i.id)).toEqual(['c']);
    const upd = await t.batch([{ type: 'item', id: 'a', base: 0, set: { title: 'x' } }]);
    expect(upd.body.results[0]).toMatchObject({ ok: false, error: 'Aufgabe wurde gelöscht.' });
    // erneutes Löschen ist ok (idempotent), ohne neue Version
    const again = await t.batch([{ type: 'item', id: 'a', base: 0, delete: true }]);
    expect(again.body.results[0].ok).toBe(true);
    expect((await t.changes(d.next)).body.items).toHaveLength(0);
  });

  it('Projekt löschen: alle Aufgaben werden Grabsteine (eine Anweisung), Delta trennt die Gruppe nicht', async () => {
    const t = await setup();
    await t.project();
    for (let i = 0; i < 12; i++) await t.item(`i${i}`);
    await t.project('p2', { name: 'Bleibt' });
    await t.batch([{ type: 'item', id: 'x', base: 0, set: { projectId: 'p2', title: 'bleibt' } }]);
    const s = (await t.changes()).body.next;
    await t.batch([{ type: 'project', id: 'p1', base: 0, delete: true }]);
    // Seitengröße 5: die 13 Zeilen mit gleicher Version kommen trotzdem in einer Seite
    const d = (await t.changes(s, 5)).body;
    expect(d.projects).toHaveLength(1);
    expect(d.items).toHaveLength(12);
    expect(d.items.every(i => i.deleted)).toBe(true);
    expect(d.more).toBe(false);
    const full = (await t.changes()).body;
    expect(full.projects.map(p => p.id)).toEqual(['p2']);
    expect(full.items.map(i => i.id)).toEqual(['x']);
    // neue Aufgabe im gelöschten Projekt → abgelehnt
    expect((await t.item('late')).ok).toBe(false);
  });

  it('restore (Rückgängig in der App): Grabstein wird wieder zur Zeile, gleiche ID; Projekt samt Aufgaben', async () => {
    const t = await setup();
    await t.project();
    await t.item('a', { estimate: 60 });
    await t.item('b', { parentId: 'a' });
    await t.batch([{ type: 'item', id: 'a', base: 0, delete: true }]);
    const s1 = (await t.changes()).body.next;
    const r = await t.batch([
      { type: 'item', id: 'a', base: 0, restore: true, set: { projectId: 'p1', title: 'a', estimate: 60, status: 'todo' } },
      { type: 'item', id: 'b', base: 0, restore: true, set: { projectId: 'p1', title: 'b', parentId: 'a', status: 'todo' } },
    ]);
    expect(r.body.results.map(x => x.ok)).toEqual([true, true]);
    expect(r.body.results[0].row).toMatchObject({ id: 'a', deleted: false, estimate: 60, title: 'a' });
    const d = (await t.changes(s1)).body;
    expect(d.items.map(i => [i.id, i.deleted]).sort()).toEqual([['a', false], ['b', false]]);
    expect((await t.changes()).body.items.map(i => i.id).sort()).toEqual(['a', 'b']);
    // restore auf einer nicht gelöschten Zeile = normales set; auf unbekannter = neu
    const n = await t.batch([
      { type: 'item', id: 'a', base: r.body.results[0].row!.version, restore: true, set: { projectId: 'p1', title: 'a2' } },
      { type: 'item', id: 'z', base: 0, restore: true, set: { projectId: 'p1', title: 'z' } },
    ]);
    expect(n.body.results.map(x => [x.ok, x.row?.title])).toEqual([[true, 'a2'], [true, 'z']]);
    // Projekt löschen und wiederherstellen (Projekt zuerst, dann Aufgaben)
    await t.batch([{ type: 'project', id: 'p1', base: 0, delete: true }]);
    const back = await t.batch([
      { type: 'project', id: 'p1', base: 0, restore: true, set: { name: 'Projekt' } },
      { type: 'item', id: 'a', base: 0, restore: true, set: { projectId: 'p1', title: 'a2' } },
    ]);
    expect(back.body.results.map(x => x.ok)).toEqual([true, true]);
    const full = (await t.changes()).body;
    expect(full.projects.map(p => p.id)).toEqual(['p1']);
    expect(full.items.map(i => i.id)).toEqual(['a']);
    // Prüfung der Struktur
    const bad = await t.j<{ error: string }>('POST', '/api/projects/batch', { token: t.token, origin: ORIGIN, body: { ops: [{ type: 'item', id: 'a', base: 0, delete: true, restore: true }] } });
    expect(bad.status).toBe(400);
  });

  it('Seiten: more/next, jede Zeile genau einmal', async () => {
    const t = await setup();
    await t.project();
    for (let i = 0; i < 9; i++) await t.item(`i${i}`);
    const seen: string[] = [];
    let since = 0;
    for (let n = 0; n < 10; n++) {
      const d = (await t.changes(since, 4)).body;
      seen.push(...d.projects.map(p => p.id), ...d.items.map(i => i.id));
      since = d.next;
      if (!d.more) break;
    }
    expect(seen.sort()).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8', 'p1']);
    expect((await t.changes(since)).body.items).toHaveLength(0);
    // Parameter prüfen
    expect((await t.j('GET', '/api/projects/changes?since=-1', { token: t.token, origin: ORIGIN })).status).toBe(400);
    expect((await t.j('GET', '/api/projects/changes?since=abc', { token: t.token, origin: ORIGIN })).status).toBe(400);
    expect((await t.j('GET', '/api/projects/changes?limit=5000', { token: t.token, origin: ORIGIN })).status).toBe(400);
  });

  it('Cron entfernt alte Grabsteine; zu alter Cursor → reset', async () => {
    const t = await setup();
    await t.project();
    await t.item('a');
    await t.item('b');
    const s = (await t.changes()).body.next;
    await t.batch([{ type: 'item', id: 'a', base: 0, delete: true }]);
    t.advance(181 * 86_400_000);
    await t.cron();
    expect(t.db.raw.prepare("SELECT COUNT(*) AS n FROM items WHERE id = 'a'").get()).toEqual({ n: 0 });
    // (Sitzung ist nach 90 Tagen abgelaufen → neu anmelden)
    const token = await t.session();
    const changes = async (since: number) => (await t.j<{ reset: boolean; next: number; items: Row[] }>('GET', `/api/projects/changes?since=${since}`, { token, origin: ORIGIN })).body;
    const d = await changes(s);
    expect(d.reset).toBe(true);
    expect(d.items.map(i => i.id)).toEqual(['b']);
    // Cursor nach dem Aufräumen ist wieder normal
    expect((await changes(d.next)).reset).toBe(false);
  });

  it('Delta-Leser sieht keine Version, deren Zeilen noch nicht geschrieben sind', async () => {
    const t = await setup();
    await t.project();
    const before = await delta(t.db, 0);
    // Version wird erst in der Transaktion vergeben → next ist immer ≤ geschriebene Zeilen
    expect(before.next).toBe(before.projects[0].version);
  });
});

describe('Änderungsprotokoll', () => {
  it('protokolliert Quelle, Operation und alte/neue Werte', async () => {
    const t = await setup();
    await t.project();
    const a = await t.item('a', { title: 'alt' });
    await t.batch([{ type: 'item', id: 'a', base: a.row!.version, set: { title: 'neu', priority: 1 } }]);
    await t.batch([{ type: 'item', id: 'a', base: 0, delete: true }]);
    const log = (await t.j<{ entries: { seq: number; entity: string; id: string; source: string; diff: { op: string; fields: Record<string, unknown> } }[] }>(
      'GET', '/api/projects/log?id=a', { token: t.token, origin: ORIGIN })).body.entries;
    expect(log.map(e => e.diff.op)).toEqual(['delete', 'update', 'create']);
    expect(log[1].diff.fields).toEqual({ title: ['alt', 'neu'], priority: [0, 1] });
    expect(log.every(e => e.source === 'app' && e.entity === 'item')).toBe(true);
    const all = (await t.j<{ entries: unknown[] }>('GET', '/api/projects/log?limit=2', { token: t.token, origin: ORIGIN })).body.entries;
    expect(all).toHaveLength(2);
    expect((await t.j('GET', '/api/projects/log?id=../x', { token: t.token, origin: ORIGIN })).status).toBe(400);
  });
});
