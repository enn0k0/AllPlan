/** Apple Erinnerungen ↔ AllPlan über Kurzbefehle (POST /api/reminders/sync). */
import { describe, expect, it } from 'vitest';
import { ORIGIN, setupApp } from './helpers/app';
import { formatDue, parseDue, priorityFromApple, priorityToApple } from '../src/reminders';

type Json = Record<string, unknown>;
interface Rem { id: string; title: string; list: string; due?: string; notes?: string; priority?: number | string; completed?: boolean | string; modified?: string }
interface SyncRes {
  ok: boolean;
  complete: Record<string, string>;
  reopen: Record<string, string>;
  update: Record<string, { title: string; due: string; notes: string; list: string; priority: number }>;
  create: { itemId: string; title: string; list: string; due: string; notes: string }[];
  counts: Record<string, number>;
  editCount: number;
  createCount: number;
  warnings: string[];
  summary: string;
}

async function setup() {
  const t = setupApp();
  const { token, session } = await t.apiToken(['reminders'], 'Kurzbefehl');
  const sync = (body: Json) => t.j<SyncRes>('POST', '/api/reminders/sync', { token, body });
  const items = async () => (await t.j<{ items: Json[]; projects: Json[] }>('GET', '/api/projects/changes', { token: session, origin: ORIGIN })).body;
  const batch = (ops: unknown[]) => t.j<{ results: { ok: boolean; row: Json; error?: string }[] }>('POST', '/api/projects/batch', { token: session, origin: ORIGIN, body: { ops } });
  const seq = () => (t.db.raw.prepare("SELECT value FROM counters WHERE name = 'seq'").get() as { value: number }).value;
  const itemByReminder = async (rid: string) => (await items()).items.find(i => (i.reminder as { id: string } | null)?.id === rid)!;
  return { t, token, session, sync, items, batch, seq, itemByReminder };
}

const R = (id: string, extra: Partial<Rem> = {}): Rem => ({ id, title: `Titel ${id}`, list: 'Einkauf', due: '', notes: '', priority: 0, completed: false, ...extra });

describe('Umwandlungen', () => {
  it('Priorität Apple ↔ AllPlan', () => {
    expect([0, 1, 4, 5, 6, 9, 10, -1].map(priorityFromApple)).toEqual([0, 3, 3, 2, 1, 1, 0, 0]);
    expect(['high', 'Mittel', '!', '', 'x', '5'].map(priorityFromApple)).toEqual([3, 2, 1, 0, 0, 2]);
    expect([0, 1, 2, 3].map(priorityToApple)).toEqual([0, 9, 5, 1]);
  });

  it('Fälligkeit: ISO mit Zone → Berliner Wanduhr, nur Datum, Mitternacht = ganztägig, Unlesbares → undefined', () => {
    const tz = 'Europe/Berlin';
    expect(parseDue('2026-12-11T08:30:00Z', tz)).toEqual({ due: '2026-12-11', dueTime: 570 });
    expect(parseDue('2026-12-11T09:30:00+01:00', tz)).toEqual({ due: '2026-12-11', dueTime: 570 });
    expect(parseDue('2026-07-01T07:00:00.000Z', tz)).toEqual({ due: '2026-07-01', dueTime: 540 });
    expect(parseDue('2026-12-11 14:05', tz)).toEqual({ due: '2026-12-11', dueTime: 845 });
    expect(parseDue('2026-12-11', tz)).toEqual({ due: '2026-12-11', dueTime: null });
    expect(parseDue('2026-12-10T23:00:00Z', tz)).toEqual({ due: '2026-12-11', dueTime: null });
    expect(parseDue('', tz)).toEqual({ due: null, dueTime: null });
    expect(parseDue('11. Dez. 2026', tz)).toBeUndefined();
    expect(parseDue('2026-02-30', tz)).toBeUndefined();
    expect(formatDue('2026-12-11', 570, tz)).toBe('2026-12-11T09:30:00+01:00');
    expect(formatDue('2026-07-01', 540, tz)).toBe('2026-07-01T09:00:00+02:00');
    expect(formatDue('2026-07-01', null, tz)).toBe('2026-07-01');
    expect(formatDue(null, null, tz)).toBe('');
  });
});

describe('Erinnerungen: Zugriff und Eingaben', () => {
  it('Token nötig, Scope reminders, Rate-Limit 30/min', async () => {
    const { t, sync } = await setup();
    expect((await t.j('POST', '/api/reminders/sync', { body: {} })).status).toBe(401);
    const s = await t.session();
    expect((await t.j('POST', '/api/reminders/sync', { token: s, body: {} })).status).toBe(401);
    const proj = await t.apiToken(['projects:read', 'projects:write']);
    expect((await t.j('POST', '/api/reminders/sync', { token: proj.token, body: {} })).status).toBe(403);
    for (let i = 0; i < 30; i++) expect((await sync({})).status).toBe(200);
    const r = await sync({});
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBeTruthy();
  });

  it('ungültige Eingaben → 400', async () => {
    const { t, sync } = await setup();
    for (const body of [
      [], { reminders: 5 }, { reminders: [{ title: 'x', list: 'L' }] }, { reminders: [{ id: 'x' }] },
      { reminders: [{ id: 'x', list: 'L', completed: 'vielleicht' }] }, { reminders: Array(501).fill(R('x')) },
      { created: [{ itemId: 'bad id', reminderId: 'r' }] }, { reminders: [R('x', { title: 5 as unknown as string })] }, { config: [] },
    ]) {
      expect((await sync(body as Json)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    // fremder Browser-Ursprung
    const { token } = await t.apiToken(['reminders']);
    expect((await t.j('POST', '/api/reminders/sync', { token, body: {}, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('Erinnerungen: Abgleich', () => {
  it('Erster Abgleich: Projekt je Liste, offene Erinnerungen importiert, erledigte nicht; Wiederholung schreibt nichts', async () => {
    const { sync, items, seq } = await setup();
    const rems = [
      R('r1', { title: 'Milch', due: '2026-12-11T09:30:00+01:00', priority: 1, notes: '3 Liter' }),
      R('r2', { title: 'Brot', priority: '5' }),
      R('r3', { title: 'Alt', completed: true }),
      R('r4', { title: 'Bericht', list: 'Arbeit', completed: 'No' }),
    ];
    const r = await sync({ reminders: rems });
    expect(r.status).toBe(200);
    expect(r.body.counts).toMatchObject({ received: 4, imported: 3, projectsCreated: 2 });
    expect(r.body.create).toEqual([]);
    const d = await items();
    expect(d.projects.map(p => [p.name, p.remindersList]).sort()).toEqual([['Arbeit', 'Arbeit'], ['Einkauf', 'Einkauf']]);
    const milch = d.items.find(i => i.title === 'Milch')!;
    expect(milch).toMatchObject({ due: '2026-12-11', dueTime: 570, priority: 3, notes: '3 Liter', status: 'todo', reminder: { id: 'r1', list: 'Einkauf' } });
    expect(d.items).toHaveLength(3);
    const before = seq();
    const again = await sync({ reminders: rems });
    expect(again.body.counts.imported).toBe(0);
    expect(Object.keys(again.body.update)).toHaveLength(0);
    expect(seq()).toBe(before); // keine einzige Zeile geschrieben
    expect((await items()).items).toHaveLength(3);
  });

  it('Änderung in Erinnerungen → Aufgabe; Änderung in AllPlan → update; danach Ruhe', async () => {
    const { sync, batch, seq, itemByReminder, t } = await setup();
    await sync({ reminders: [R('r1', { title: 'Milch' })] });
    await sync({ reminders: [R('r1', { title: 'Hafermilch', notes: 'Bio' })] });
    let it = await itemByReminder('r1');
    expect(it).toMatchObject({ title: 'Hafermilch', notes: 'Bio' });
    // Protokoll: source = shortcut
    const s = await t.session();
    const log = (await t.j<{ entries: Json[] }>('GET', `/api/projects/log?id=${it.id}`, { token: s, origin: ORIGIN })).body.entries;
    expect(log.every(e => e.source === 'shortcut')).toBe(true);
    // App ändert Titel und Fälligkeit
    await batch([{ type: 'item', id: it.id, base: it.version, set: { title: 'Hafermilch (2x)', due: '2026-12-12', dueTime: 600 } }]);
    const r = await sync({ reminders: [R('r1', { title: 'Hafermilch', notes: 'Bio' })] });
    expect(r.body.update.r1).toEqual({ title: 'Hafermilch (2x)', due: '2026-12-12T10:00:00+01:00', notes: 'Bio', list: 'Einkauf', priority: 0, priorityText: 'none' });
    it = await itemByReminder('r1');
    expect(it.title).toBe('Hafermilch (2x)'); // nicht zurückgesetzt
    // Kurzbefehl hat die Änderung übernommen → nächster Abgleich ruhig
    const before = seq();
    const r2 = await sync({ reminders: [R('r1', { title: 'Hafermilch (2x)', notes: 'Bio', due: '2026-12-12T09:00:00Z' })] });
    expect(r2.body.update).toEqual({});
    expect(seq()).toBe(before);
  });

  it('beide Seiten geändert: jüngere Änderung gewinnt (modified), ohne modified gewinnt die Erinnerung', async () => {
    const { sync, batch, itemByReminder, t } = await setup();
    await sync({ reminders: [R('r1', { title: 'A' }), R('r2', { title: 'B' })] });
    const i1 = await itemByReminder('r1');
    const i2 = await itemByReminder('r2');
    await batch([
      { type: 'item', id: i1.id, base: i1.version, set: { title: 'A app' } },
      { type: 'item', id: i2.id, base: i2.version, set: { title: 'B app' } },
    ]);
    const appTime = new Date(t.now()).getTime();
    const r = await sync({ reminders: [
      R('r1', { title: 'A erinnerung', modified: new Date(appTime + 60_000).toISOString() }),
      R('r2', { title: 'B erinnerung', modified: new Date(appTime - 60_000).toISOString() }),
    ] });
    expect((await itemByReminder('r1')).title).toBe('A erinnerung');
    expect(r.body.update.r1).toBeUndefined();
    expect((await itemByReminder('r2')).title).toBe('B app');
    expect(r.body.update.r2.title).toBe('B app');
    // ohne modified
    const i3 = await itemByReminder('r1');
    await batch([{ type: 'item', id: i3.id, base: i3.version, set: { title: 'A app 2' } }]);
    await sync({ reminders: [R('r1', { title: 'A erinnerung 2' }), R('r2', { title: 'B app' })] });
    expect((await itemByReminder('r1')).title).toBe('A erinnerung 2');
  });

  it('Erledigt: in Erinnerungen abgehakt → Spalte „Erledigt“; in AllPlan erledigt → complete; wieder geöffnet → reopen; gelöscht → complete', async () => {
    const { sync, batch, itemByReminder } = await setup();
    await sync({ reminders: [R('r1'), R('r2'), R('r3')] });
    await sync({ reminders: [R('r1', { completed: true }), R('r2'), R('r3')] });
    expect((await itemByReminder('r1')).status).toBe('done');
    const i2 = await itemByReminder('r2');
    const i3 = await itemByReminder('r3');
    await batch([{ type: 'item', id: i2.id, base: i2.version, set: { status: 'done' } }, { type: 'item', id: i3.id, base: 0, delete: true }]);
    const r = await sync({ reminders: [R('r1', { completed: true }), R('r2'), R('r3')] });
    expect(r.body.complete).toEqual({ r2: '1', r3: '1' });
    expect(r.body.editCount).toBe(2);
    // in Erinnerungen wieder geöffnet → Aufgabe zurück in die Standardspalte
    await sync({ reminders: [R('r1', { completed: false }), R('r2', { completed: true }), R('r3', { completed: true })] });
    expect((await itemByReminder('r1')).status).toBe('todo');
    // in AllPlan wieder geöffnet → reopen
    const j2 = await itemByReminder('r2');
    await batch([{ type: 'item', id: j2.id, base: j2.version, set: { status: 'doing' } }]);
    const r2 = await sync({ reminders: [R('r1'), R('r2', { completed: true }), R('r3', { completed: true })] });
    expect(r2.body.reopen).toEqual({ r2: '1' });
    expect(r2.body.complete).toEqual({});
  });

  it('In AllPlan angelegt → create; kein erneutes Angebot binnen 10 min; Rückmeldung verknüpft; keine Doppel', async () => {
    const { t, sync, batch, items } = await setup();
    await sync({ reminders: [R('r1', { title: 'Milch' })] });
    const proj = (await items()).projects[0];
    await batch([
      { type: 'item', id: 'neu1', base: 0, set: { projectId: proj.id, title: 'Eier', due: '2026-12-12', notes: 'Bio', priority: 3 } },
      { type: 'item', id: 'neu2', base: 0, set: { projectId: proj.id, title: 'Butter' } },
      { type: 'item', id: 'sub', base: 0, set: { projectId: proj.id, title: 'Unteraufgabe', parentId: 'neu1' } },
      { type: 'item', id: 'fertig', base: 0, set: { projectId: proj.id, title: 'Schon erledigt', status: 'done' } },
    ]);
    const r = await sync({ reminders: [R('r1', { title: 'Milch' })] });
    expect(r.body.create).toEqual([
      { itemId: 'neu1', title: 'Eier', list: 'Einkauf', due: '2026-12-12', notes: 'Bio', priority: 1, priorityText: 'high' },
      { itemId: 'neu2', title: 'Butter', list: 'Einkauf', due: '', notes: '', priority: 0, priorityText: 'none' },
    ]);
    expect((await sync({ reminders: [] })).body.create).toEqual([]);
    // Rückmeldung (zweiter Aufruf des Kurzbefehls)
    const c = await sync({ created: [{ itemId: 'neu1', reminderId: 'r-neu1' }] });
    expect(c.body.counts.linked).toBe(1);
    // neu2: Rückmeldung fehlte, Erinnerung taucht beim nächsten Mal auf → wird verknüpft statt doppelt importiert
    const r3 = await sync({ reminders: [R('r1', { title: 'Milch' }), R('r-neu1', { title: 'Eier', due: '2026-12-12', notes: 'Bio', priority: 1 }), R('r-neu2', { title: 'Butter' })] });
    expect(r3.body.counts.imported).toBe(0);
    expect(r3.body.update).toEqual({});
    const all = (await items()).items;
    expect(all.filter(i => i.title === 'Butter')).toHaveLength(1);
    expect(all.find(i => i.id === 'neu2')!.reminder).toEqual({ id: 'r-neu2', list: 'Einkauf' });
    expect(all.find(i => i.id === 'neu1')!.reminder).toEqual({ id: 'r-neu1', list: 'Einkauf' });
    // nach 10 min wird nichts mehr angeboten (alles verknüpft)
    t.advance(11 * 60_000);
    expect((await sync({ reminders: [] })).body.create).toEqual([]);
    // falsche Rückmeldungen
    const w = await sync({ created: [{ itemId: 'gibtsnicht', reminderId: 'x' }, { itemId: 'neu2', reminderId: 'anders' }] });
    expect(w.body.warnings).toHaveLength(2);
  });

  it('Angebot ohne Rückmeldung wird nach 10 min erneut angeboten', async () => {
    const { t, sync, batch, items } = await setup();
    await sync({ reminders: [R('r1')] });
    const proj = (await items()).projects[0];
    await batch([{ type: 'item', id: 'x', base: 0, set: { projectId: proj.id, title: 'X' } }]);
    expect((await sync({})).body.create).toHaveLength(1);
    t.advance(5 * 60_000);
    expect((await sync({})).body.create).toHaveLength(0);
    t.advance(6 * 60_000);
    expect((await sync({})).body.create).toHaveLength(1);
  });

  it('Liste gewechselt: in Erinnerungen → Aufgabe zieht ins Projekt der neuen Liste; in AllPlan → update.list', async () => {
    const { sync, batch, items, itemByReminder } = await setup();
    await sync({ reminders: [R('r1', { list: 'Einkauf' }), R('r2', { list: 'Arbeit' })] });
    await sync({ reminders: [R('r1', { list: 'Arbeit' }), R('r2', { list: 'Arbeit' })] });
    const d = await items();
    const arbeit = d.projects.find(p => p.name === 'Arbeit')!;
    expect((await itemByReminder('r1')).projectId).toBe(arbeit.id);
    const einkauf = d.projects.find(p => p.name === 'Einkauf')!;
    const i2 = await itemByReminder('r2');
    await batch([{ type: 'item', id: i2.id, base: i2.version, set: { projectId: einkauf.id } }]);
    const r = await sync({ reminders: [R('r1', { list: 'Arbeit' }), R('r2', { list: 'Arbeit' })] });
    expect(r.body.update.r2.list).toBe('Einkauf');
    expect((await itemByReminder('r2')).projectId).toBe(einkauf.id);
  });

  it('config.createProjects = false: unbekannte Listen werden übersprungen; Projekt per remindersList verknüpfbar', async () => {
    const { sync, batch, items } = await setup();
    await batch([{ type: 'project', id: 'p1', base: 0, set: { name: 'Haushalt', remindersList: 'Zuhause' } }]);
    const r = await sync({ reminders: [R('a', { list: 'Zuhause' }), R('b', { list: 'Fremd' })], config: { createProjects: false } });
    expect(r.body.counts).toMatchObject({ imported: 1, projectsCreated: 0 });
    expect((await items()).items.map(i => i.projectId)).toEqual(['p1']);
  });

  it('Kurzbefehle-Eigenheiten: einzelnes Wörterbuch statt Liste, leere Variable als ""; editCount/createCount', async () => {
    const { sync, items } = await setup();
    const one = await sync({ reminders: R('r1', { title: 'Einzeln', completed: 'Nein' }), created: '' });
    expect(one.status).toBe(200);
    expect(one.body.counts.imported).toBe(1);
    expect((await items()).items[0].title).toBe('Einzeln');
    const r = await sync({ reminders: R('r1', { title: 'Einzeln', completed: 'Ja' }) });
    expect(r.body).toMatchObject({ editCount: 0, createCount: 0 });
    const i = (await items()).items[0];
    expect(i.status).toBe('done');
  });

  it('unlesbares Datum lässt die Fälligkeit unverändert', async () => {
    const { sync, itemByReminder } = await setup();
    await sync({ reminders: [R('r1', { due: '2026-12-11' })] });
    await sync({ reminders: [R('r1', { due: '11. Dezember' })] });
    expect((await itemByReminder('r1')).due).toBe('2026-12-11');
  });
});
