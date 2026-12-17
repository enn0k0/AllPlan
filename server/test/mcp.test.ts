/** API-Tokens, Scopes, Rate-Limit und der MCP-Server (/mcp). */
import { describe, expect, it } from 'vitest';
import { mcpClient, ORIGIN, PASSWORD, setupApp } from './helpers/app';

type Json = Record<string, unknown>;

async function withProject() {
  const t = setupApp();
  const { token, session, id } = await t.apiToken(['projects:read', 'projects:write'], 'Claude Code');
  await t.j('POST', '/api/projects/batch', {
    token: session, origin: ORIGIN, body: {
      ops: [
        { type: 'project', id: 'p1', set: { name: 'Haushalt', weeklyMinutes: 120 } },
        { type: 'project', id: 'p2', set: { name: 'Arbeit' } },
        { type: 'item', id: 'a', set: { projectId: 'p1', title: 'Fenster putzen', estimate: 60, due: '2026-12-09', tags: ['putzen'] } },
        { type: 'item', id: 'b', set: { projectId: 'p1', title: 'Keller', notes: 'Fahrrad reparieren', status: 'doing' } },
        { type: 'item', id: 'c', set: { projectId: 'p1', title: 'Erledigtes', status: 'done', estimate: 15 } },
        { type: 'item', id: 'd', set: { projectId: 'p2', title: 'Bericht', due: '2026-12-12', estimate: 90 } },
      ],
    },
  });
  return { t, token, session, tokenId: id, mcp: mcpClient(t, token) };
}

describe('Tokens (Verwaltung nur mit Sitzung)', () => {
  it('anlegen: Klartext genau einmal, Liste ohne Geheimnis, Hash in der DB', async () => {
    const t = setupApp();
    const s = await t.session();
    const r = await t.j<Json>('POST', '/api/tokens', { token: s, origin: ORIGIN, body: { name: 'Kurzbefehl', scopes: ['reminders'] } });
    expect(r.status).toBe(201);
    const token = r.body.token as string;
    expect(token).toMatch(/^ap_[A-Za-z0-9_-]{43}$/);
    expect(token).not.toBe(PASSWORD);
    expect(r.body).toMatchObject({ name: 'Kurzbefehl', kind: 'api', scopes: ['reminders'], prefix: token.slice(0, 7), revokedAt: null });
    const list = await t.j<{ tokens: Json[]; mcpUrl: string; remindersUrl: string }>('GET', '/api/tokens', { token: s, origin: ORIGIN });
    expect(list.body.mcpUrl).toBe('https://allplan-api.example.workers.dev/mcp');
    expect(list.body.remindersUrl).toContain('/api/reminders/sync');
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(list.body.tokens[0]).not.toHaveProperty('token');
    const rows = t.db.raw.prepare('SELECT * FROM api_tokens').all();
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('Eingaben prüfen; ohne Sitzung kein Zugriff; Token kann keine Tokens anlegen', async () => {
    const t = setupApp();
    const s = await t.session();
    for (const body of [{ name: '', scopes: ['reminders'] }, { name: 'x'.repeat(81), scopes: ['reminders'] }, { name: 'x', scopes: [] },
      { name: 'x', scopes: ['admin'] }, { name: 'x', scopes: 'reminders' }, { name: 'x\u0007y', scopes: ['reminders'] }]) {
      expect((await t.j('POST', '/api/tokens', { token: s, origin: ORIGIN, body })).status).toBe(400);
    }
    expect((await t.j('POST', '/api/tokens', { origin: ORIGIN, body: { name: 'x', scopes: ['reminders'] } })).status).toBe(401);
    const { token } = await t.apiToken(['projects:read', 'projects:write', 'reminders']);
    expect((await t.j('POST', '/api/tokens', { token, origin: ORIGIN, body: { name: 'x', scopes: ['reminders'] } })).status).toBe(401);
    expect((await t.j('POST', '/api/login', { origin: ORIGIN, body: { password: token } })).status).toBe(401);
  });

  it('widerrufen wirkt sofort; löschen nur nach Widerruf; höchstens 50 aktive', async () => {
    const { t, token, session, tokenId, mcp } = await withProject();
    expect((await mcp.rpc('ping')).status).toBe(200);
    expect((await t.j('POST', `/api/tokens/${tokenId}/delete`, { token: session, origin: ORIGIN })).status).toBe(404);
    expect((await t.j('POST', `/api/tokens/${tokenId}/revoke`, { token: session, origin: ORIGIN })).status).toBe(200);
    expect((await t.j('POST', `/api/tokens/${tokenId}/revoke`, { token: session, origin: ORIGIN })).status).toBe(404);
    const r = await mcp.rpc('ping');
    expect(r.status).toBe(401);
    expect(r.headers.get('WWW-Authenticate')).toContain('error="invalid_token"');
    const list = (await t.j<{ tokens: Json[] }>('GET', '/api/tokens', { token: session, origin: ORIGIN })).body.tokens;
    expect(list.find(x => x.id === tokenId)!.revokedAt).not.toBeNull();
    expect((await t.j('POST', `/api/tokens/${tokenId}/delete`, { token: session, origin: ORIGIN })).status).toBe(200);
    void token;
    for (let i = 0; i < 50; i++) await t.apiToken(['reminders']);
    expect((await t.j('POST', '/api/tokens', { token: session, origin: ORIGIN, body: { name: 'zu viel', scopes: ['reminders'] } })).status).toBe(400);
  });
});

describe('MCP: Authentifizierung, Scopes, Rate-Limit', () => {
  it('ohne/mit falschem Token 401 mit WWW-Authenticate (resource_metadata)', async () => {
    const t = setupApp();
    for (const token of [undefined, 'ap_falsch', PASSWORD, 'x'.repeat(300)]) {
      const r = await t.j('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
      expect(r.status).toBe(401);
      expect(r.headers.get('WWW-Authenticate')).toContain('resource_metadata="https://allplan-api.example.workers.dev/.well-known/oauth-protected-resource/mcp"');
    }
    // App-Sitzung ist kein MCP-Token
    const s = await t.session();
    expect((await t.j('POST', '/mcp', { token: s, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status).toBe(401);
  });

  it('Token nur mit "reminders" → 403 insufficient_scope; Lese-Token darf nicht schreiben', async () => {
    const { t } = await withProject();
    const rem = await t.apiToken(['reminders']);
    const r = await t.j('POST', '/mcp', { token: rem.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(r.status).toBe(403);
    expect(r.headers.get('WWW-Authenticate')).toContain('insufficient_scope');
    const ro = await t.apiToken(['projects:read']);
    const m = mcpClient(t, ro.token);
    expect((await m.tool('list_projects')).isError).toBe(false);
    const w = await m.tool('create_task', { project: 'p1', title: 'x' });
    expect(w.isError).toBe(true);
    expect(w.text).toContain('projects:write');
    // MCP-Token darf nicht an den Erinnerungen-Endpunkt
    const { token } = await t.apiToken(['projects:read', 'projects:write']);
    expect((await t.j('POST', '/api/reminders/sync', { token, body: { reminders: [] } })).status).toBe(403);
  });

  it('Rate-Limit 60/min mit Retry-After, danach wieder frei; Tageslimit', async () => {
    const { t, mcp } = await withProject();
    t.setNow(Date.UTC(2026, 11, 10, 9, 0, 10));
    for (let i = 0; i < 60; i++) expect((await mcp.rpc('ping')).status).toBe(200);
    const r = await mcp.rpc('ping');
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('50');
    t.advance(60_000);
    expect((await mcp.rpc('ping')).status).toBe(200);
    // Tageslimit
    t.db.raw.prepare('UPDATE api_tokens SET day_count = 2000').run();
    const d = await mcp.rpc('ping');
    expect(d.status).toBe(429);
    expect(Number(d.headers.get('Retry-After'))).toBeGreaterThan(3600);
    // nur ein Schreibvorgang je Anfrage (keine Zusatzzeilen)
    expect(t.db.raw.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 1 });
  });

  it('Ursprung: claude.ai und App erlaubt, fremde Browser-Ursprünge 403 (DNS-Rebinding)', async () => {
    const { t, token } = await withProject();
    const body = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await t.j('POST', '/mcp', { token, body, origin: 'https://evil.example' })).status).toBe(403);
    const ok = await t.j('POST', '/mcp', { token, body, origin: 'https://claude.ai' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://claude.ai');
    const pre = await t.call('OPTIONS', '/mcp', { origin: 'https://claude.ai' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Headers')).toContain('MCP-Protocol-Version');
    expect(pre.headers.get('Access-Control-Expose-Headers')).toContain('WWW-Authenticate');
    expect((await t.call('OPTIONS', '/mcp', { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('MCP: Protokoll', () => {
  it('initialize handelt die Version aus; Notifications → 202; GET/DELETE → 405', async () => {
    const { t, token, mcp } = await withProject();
    const init = await t.j<Json>('POST', '/mcp', {
      token, headers: { Accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get('Content-Type')).toContain('application/json');
    expect(init.body).toMatchObject({ jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'allplan' } } });
    const old = await mcp.rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect((old.body as { result: Json }).result.protocolVersion).toBe('2025-11-25');
    const n = await t.call('POST', '/mcp', { token, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    expect(n.status).toBe(202);
    expect(await n.text()).toBe('');
    expect((await t.call('GET', '/mcp', { token })).status).toBe(405);
    expect((await t.call('DELETE', '/mcp', { token })).status).toBe(405);
  });

  it('Fehler: Parse, ungültige Anfrage, unbekannte Methode/Werkzeug, falsche Version, falscher Content-Type, Batch', async () => {
    const { t, token, mcp } = await withProject();
    const parse = await t.j<Json>('POST', '/mcp', { token, body: '{nope' });
    expect(parse.status).toBe(400);
    expect(parse.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } });
    expect((await mcp.raw({ id: 1, method: 'ping' })).body).toMatchObject({ error: { code: -32600 } });
    expect((await mcp.raw({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' })).body).toMatchObject({ error: { code: -32600 } });
    expect((await mcp.rpc('resources/list')).body).toMatchObject({ error: { code: -32601 } });
    expect((await mcp.rpc('tools/call', { name: 'drop_database', arguments: {} })).body).toMatchObject({ error: { code: -32602 } });
    expect((await mcp.rpc('tools/call', { name: 'list_projects', arguments: [] })).body).toMatchObject({ error: { code: -32602 } });
    expect((await mcp.rpc('ping', 'x')).body).toMatchObject({ error: { code: -32602 } });
    expect((await mcp.raw({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '2000-01-01' })).status).toBe(400);
    expect((await t.j('POST', '/mcp', { token, raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    const batch = await mcp.raw([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
    expect(Array.isArray(batch.body)).toBe(true);
    expect((batch.body as unknown as Json[]).map(x => x.id)).toEqual([1, 2]);
    expect((await mcp.raw([])).body).toMatchObject({ error: { code: -32600 } });
    // Antworten des Clients werden ignoriert → 202
    expect((await mcp.raw({ jsonrpc: '2.0', id: 5, result: {} })).status).toBe(202);
    expect((await t.j('POST', '/mcp', { token, body: JSON.stringify({ x: 'y'.repeat(300_000) }) })).status).toBe(413);
  });

  it('tools/list: alle Werkzeuge mit Schema und Annotationen', async () => {
    const { mcp } = await withProject();
    const r = (await mcp.rpc('tools/list')).body as { result: { tools: { name: string; inputSchema: Json; annotations: Json }[] } };
    expect(r.result.tools.map(x => x.name)).toEqual([
      'list_projects', 'list_tasks', 'get_task', 'create_task', 'add_subtask', 'update_task', 'move_task', 'search', 'get_schedule_info',
    ]);
    for (const tool of r.result.tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
    }
  });

  it('structuredContent nur ab 2025-06-18', async () => {
    const { t, token } = await withProject();
    const oldC = mcpClient(t, token, '2025-03-26');
    const r = await oldC.rpc('tools/call', { name: 'list_projects', arguments: {} });
    expect((r.body as { result: Json }).result).not.toHaveProperty('structuredContent');
  });
});

describe('MCP: Werkzeuge', () => {
  it('list_projects / list_tasks mit Filtern / search / get_schedule_info', async () => {
    const { mcp } = await withProject();
    const lp = await mcp.tool<{ projects: Json[] }>('list_projects');
    expect(lp.data.projects).toHaveLength(2);
    expect(lp.data.projects[0]).toMatchObject({ id: 'p2', name: 'Arbeit' });
    expect(JSON.parse(lp.text)).toEqual(lp.data);
    const all = await mcp.tool<{ tasks: Json[] }>('list_tasks');
    expect(all.data.tasks.map(x => x.id).sort()).toEqual(['a', 'b', 'd']);
    expect((await mcp.tool<{ tasks: Json[] }>('list_tasks', { includeDone: true })).data.tasks).toHaveLength(4);
    expect((await mcp.tool<{ tasks: Json[] }>('list_tasks', { project: 'haushalt', status: 'In Arbeit' })).data.tasks.map(x => x.id)).toEqual(['b']);
    expect((await mcp.tool<{ tasks: Json[] }>('list_tasks', { dueBefore: '2026-12-10' })).data.tasks.map(x => x.id)).toEqual(['a']);
    expect((await mcp.tool<{ tasks: Json[] }>('list_tasks', { text: 'fahrrad' })).data.tasks.map(x => x.id)).toEqual(['b']);
    expect((await mcp.tool('list_tasks', { status: 'todo' })).isError).toBe(true);
    expect((await mcp.tool('list_tasks', { project: 'gibtsnicht' })).text).toContain('not found');
    expect((await mcp.tool('list_tasks', { limit: 0 })).isError).toBe(true);
    expect((await mcp.tool('list_tasks', { bogus: 1 })).text).toContain('Unknown argument');
    const s = await mcp.tool<{ tasks: Json[] }>('search', { query: 'putzen' });
    expect(s.data.tasks.map(x => x.id)).toEqual(['a']);
    const info = await mcp.tool<{ today: string; projects: Json[] }>('get_schedule_info', { project: 'Haushalt' });
    expect(info.data.today).toBe('2026-12-10');
    expect(info.data.projects[0]).toMatchObject({ weeklyTargetMinutes: 120, openTasks: 2, estimatedOpenMinutes: 60, focusQueueMinutes: 60, overdue: [{ id: 'a' }] });
    expect((info.data as Json).focus).toBeNull(); // noch kein Planer-Dokument
  });

  it('get_schedule_info: Fokuszeit und Anfang der Fokus-Liste aus dem Planer-Dokument', async () => {
    const { t, session, mcp } = await withProject();
    const data = {
      version: 4, events: [{ id: 'fx', kind: 'focus', title: 'Fokuszeit', start: 480, end: 600, weekdays: [3] }],
      goals: [{ id: 'focus-time', title: 'Fokuszeit', kind: 'hours', target: 5, focusTime: true }], tasks: [], settings: {},
      blocks: [{ id: 'fb', weekStart: '2026-12-07', date: '2026-12-11', start: 600, end: 720, source: { type: 'goal', id: 'focus-time' }, status: 'planned' }],
      projectTasks: [
        { id: 'a', projectId: 'p1', project: 'Haushalt', title: 'Fenster putzen', minutes: 60, priority: 2, done: false, deadline: '2026-12-09' },
        { id: 'd', projectId: 'p2', project: 'Arbeit', title: 'Bericht', minutes: 90, priority: 2, done: false, deadline: '2026-12-12' },
        { id: 'x', projectId: 'p2', project: 'Arbeit', title: 'Erledigt', minutes: 30, priority: 2, done: true },
      ],
      focusSessions: [{ id: 's', date: '2026-12-08', start: 600, end: 630, title: 'Bericht', ref: { type: 'project', id: 'd' } }],
      focus: { order: ['project:d'] },
    };
    expect((await t.j('PUT', '/api/docs/planner', { token: session, origin: ORIGIN, body: { baseVersion: 0, data } })).status).toBe(200);
    const info = await mcp.tool<{ focus: Json }>('get_schedule_info');
    expect(info.data.focus).toMatchObject({
      weeklyHours: 5, fixedFocusTimes: [{ weekdays: [3], start: 480, end: 600 }],
      plannedNext7DaysMinutes: 120 + 120, // Fokusblock Fr + feste Fokuszeit Do (heute) workedThisWeekMinutes: 30, manualOrder: true, queueLength: 2,
      queue: [{ id: 'd', title: 'Bericht', remainingMinutes: 60 }, { id: 'a', title: 'Fenster putzen', due: '2026-12-09' }],
    });
    const only = await mcp.tool<{ focus: Json }>('get_schedule_info', { project: 'Haushalt' });
    expect((only.data.focus.queue as Json[]).map(q => q.id)).toEqual(['a']);
  });

  it('goalId: anlegen, ändern, erben (null), „kein Ziel“ (""), prüfen; list/get liefern es; Schema beschreibt es', async () => {
    const { t, session, mcp } = await withProject();
    const c = await mcp.tool<{ created: Json }>('create_task', { project: 'Haushalt', title: 'Kapitel 2 schreiben', goalId: 'goal-thesis' });
    expect(c.isError).toBe(false);
    const id = c.data.created.id as string;
    expect(c.data.created).toMatchObject({ goalId: 'goal-thesis' });
    expect((await mcp.tool<{ tasks: Json[] }>('list_tasks', { text: 'kapitel' })).data.tasks[0]).toMatchObject({ id, goalId: 'goal-thesis' });
    expect((await mcp.tool<{ goalId: unknown }>('get_task', { id })).data.goalId).toBe('goal-thesis');
    expect((await mcp.tool<{ updated: Json }>('update_task', { id, goalId: '' })).data.updated.goalId).toBe('');
    expect((await mcp.tool<{ updated: Json }>('update_task', { id, goalId: null })).data.updated.goalId).toBeNull();
    for (const goalId of ['x'.repeat(65), 42, ['a'], 'a\u0007b']) expect((await mcp.tool('update_task', { id, goalId })).isError, String(goalId).slice(0, 20)).toBe(true);
    expect((await mcp.tool<{ created: Json }>('add_subtask', { parentId: id, title: 'Gliederung', goalId: 'g2' })).data.created.goalId).toBe('g2');
    // ohne goalId: null (erbt)
    expect((await mcp.tool<{ goalId: unknown }>('get_task', { id: 'a' })).data.goalId).toBeNull();
    // Standard-Ziel des Projekts (App setzt es) erscheint in list_projects
    const ch = await t.j<{ projects: { id: string; version: number }[] }>('GET', '/api/projects/changes?since=0', { token: session, origin: ORIGIN });
    const pv = ch.body.projects.find(p => p.id === 'p1')!.version;
    await t.j('POST', '/api/projects/batch', { token: session, origin: ORIGIN, body: { ops: [{ type: 'project', id: 'p1', base: pv, set: { goalId: 'goal-thesis' } }] } });
    const lp = await mcp.tool<{ projects: Json[] }>('list_projects');
    expect(lp.data.projects.find(p => p.id === 'p1')).toMatchObject({ goalId: 'goal-thesis' });
    // im Werkzeug-Schema beschrieben
    const list = await mcp.rpc('tools/list');
    const tools = (list.body as { result: { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] } }).result.tools;
    for (const n of ['create_task', 'update_task']) expect(tools.find(x => x.name === n)!.inputSchema.properties.goalId.description).toContain('goal');
  });

  it('create_task, add_subtask, update_task, move_task, get_task; Protokoll mit source=claude', async () => {
    const { t, session, tokenId, mcp } = await withProject();
    const c = await mcp.tool<{ created: Json }>('create_task', {
      project: 'Haushalt', title: 'Steuer', priority: 'high', due: '2026-12-20', dueTime: '09:30', estimateMinutes: 45,
      tags: ['geld'], checklist: ['Belege', { text: 'Formular', done: true }], position: 'top',
    });
    expect(c.isError).toBe(false);
    const id = c.data.created.id as string;
    expect(c.data.created).toMatchObject({ title: 'Steuer', status: 'todo', priority: 'high', due: '2026-12-20', dueTime: '09:30', estimateMinutes: 45, checklist: [{ text: 'Belege', done: false }, { text: 'Formular', done: true }] });
    const sub = await mcp.tool<{ created: Json }>('add_subtask', { parentId: id, title: 'Belege sammeln' });
    expect(sub.data.created).toMatchObject({ parentId: id, project: 'Haushalt' });
    expect((await mcp.tool('add_subtask', { parentId: sub.data.created.id, title: 'zu tief' })).isError).toBe(true);
    const u = await mcp.tool<{ updated: Json }>('update_task', { id, appendNotes: 'Frist beachten', estimateMinutes: null });
    expect(u.data.updated).toMatchObject({ notes: 'Frist beachten', estimateMinutes: null });
    const u2 = await mcp.tool<{ updated: Json }>('update_task', { id, appendNotes: 'Zweite Zeile', checklist: [{ text: 'Belege', done: true }] });
    expect(u2.data.updated.notes).toBe('Frist beachten\n\nZweite Zeile');
    expect((u2.data.updated.checklist as Json[])[0].id).toBe(((c.data.created.checklist as Json[])[0]).id);
    // ungültige Eingaben → isError, nichts geändert
    for (const args of [{ id, priority: 'urgent' }, { id, due: '20.12.2026' }, { id, dueTime: '25:00' }, { id, title: '' }, { id, notes: 'x'.repeat(20_001) }, { id: 'nope', title: 'x' }, { id }]) {
      expect((await mcp.tool('update_task', args)).isError, JSON.stringify(args).slice(0, 60)).toBe(true);
    }
    // erledigen und in anderes Projekt verschieben (Unteraufgabe zieht mit)
    const done = await mcp.tool<{ moved: Json }>('move_task', { id, done: true });
    expect(done.data.moved).toMatchObject({ status: 'done', done: true });
    const mv = await mcp.tool<{ moved: Json }>('move_task', { id, project: 'Arbeit', status: 'doing', position: 0 });
    expect(mv.data.moved).toMatchObject({ projectId: 'p2', status: 'doing', subtasks: [{ project: 'Arbeit' }] });
    expect((await mcp.tool('move_task', { id, status: 'todo', done: true })).isError).toBe(true);
    expect((await mcp.tool('move_task', { id, status: 'gibtsnicht' })).text).toContain('Columns:');
    // Unteraufgabe zur Aufgabe machen
    const lift = await mcp.tool<{ moved: Json }>('move_task', { id: sub.data.created.id, parentId: null });
    expect(lift.data.moved).not.toHaveProperty('parentId');
    const g = await mcp.tool<{ notes: string; subtasks: Json[] }>('get_task', { id });
    expect(g.data.notes).toContain('Zweite Zeile');
    expect((await mcp.tool('get_task', { id: 'nope' })).isError).toBe(true);
    const log = (await t.j<{ entries: { source: string; actor: string }[] }>('GET', `/api/projects/log?id=${id}`, { token: session, origin: ORIGIN })).body.entries;
    expect(log.length).toBeGreaterThanOrEqual(4);
    expect(log.every(e => e.source === 'claude' && e.actor === tokenId)).toBe(true);
    // App sieht die Änderungen im Delta
    const d = (await t.j<{ items: Json[] }>('GET', '/api/projects/changes', { token: session, origin: ORIGIN })).body;
    expect(d.items.find(x => x.id === id)).toMatchObject({ projectId: 'p2', status: 'doing' });
  });

  it('Eingaben mit HTML/Steuerzeichen: Steuerzeichen abgelehnt, Text unverändert gespeichert', async () => {
    const { mcp } = await withProject();
    expect((await mcp.tool('create_task', { project: 'p1', title: 'a\u0007b' })).isError).toBe(true);
    const r = await mcp.tool<{ created: Json }>('create_task', { project: 'p1', title: '<script>alert(1)</script>' });
    expect(r.data.created.title).toBe('<script>alert(1)</script>');
  });
});
