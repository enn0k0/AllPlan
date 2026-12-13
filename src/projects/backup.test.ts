import { describe, expect, it } from 'vitest';
import { BACKUP_PROJECTS_KEY, parseBackup } from '../Panels';
import { emptyData } from '../store';
import { memoryKV } from './kv';
import { ProjectStore } from './store';

const offline = { loggedIn: false, getState: () => ({ serverUrl: '' }), request: async () => { throw new Error('offline'); } };

describe('Backup mit Projekten', () => {
  it('Export enthält Projekte; Import trennt sie vom Planer-Dokument und reiht sie als Operationen ein', async () => {
    const a = new ProjectStore(offline, { kv: memoryKV(), setTimer: () => 0, clearTimer: () => undefined });
    await a.load();
    const p = a.createProject({ name: 'Umzug' });
    a.createItem({ projectId: p, title: 'Kartons', estimate: 60 });
    const file = JSON.stringify({ ...emptyData(), [BACKUP_PROJECTS_KEY]: a.exportRows() });

    const b = parseBackup(file);
    expect(BACKUP_PROJECTS_KEY in b.data).toBe(false);
    expect(b.projects).toHaveLength(1);
    const c = new ProjectStore(offline, { kv: memoryKV(), setTimer: () => 0, clearTimer: () => undefined });
    await c.load();
    expect(c.importRows(b.projects!, b.items!)).toEqual({ projects: 1, items: 1 });
    expect(c.getSnapshot().items[0]).toMatchObject({ title: 'Kartons', estimate: 60, projectId: p });
    // Altes Backup ohne Projekte
    expect(parseBackup(JSON.stringify(emptyData())).projects).toBeNull();
  });
});
