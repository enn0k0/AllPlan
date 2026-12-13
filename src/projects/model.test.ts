import { describe, expect, it } from 'vitest';
import { between, bySort, filterItems, groupItems, Item, moveColumn, moveTo, newColumnId, newItem, sortItems, DEFAULT_COLUMNS } from './model';

const it_ = (id: string, status: string, sort: number, p: Partial<Item> = {}) => newItem(id, { projectId: 'p', title: id, status, sort, ...p });

/** Board nach einer Verschiebung: Spalte → IDs in Reihenfolge. */
function apply(items: Item[], id: string, status: string, index: number) {
  const patch = moveTo(items, id, status, index);
  const next = items.map(x => (patch[x.id] ? { ...x, ...patch[x.id] } : x));
  return (s: string) => next.filter(x => x.status === s).sort(bySort).map(x => x.id);
}

describe('Board: Sortierung und Verschieben', () => {
  const items = [it_('a', 'todo', 1), it_('b', 'todo', 2), it_('c', 'todo', 3), it_('d', 'doing', 1)];

  it('innerhalb einer Spalte nach oben/unten', () => {
    expect(apply(items, 'c', 'todo', 0)('todo')).toEqual(['c', 'a', 'b']);
    expect(apply(items, 'a', 'todo', 2)('todo')).toEqual(['b', 'c', 'a']);
    expect(apply(items, 'a', 'todo', 1)('todo')).toEqual(['b', 'a', 'c']);
  });

  it('in eine andere Spalte (setzt status)', () => {
    const patch = moveTo(items, 'b', 'doing', 0);
    expect(patch.b.status).toBe('doing');
    expect(Object.keys(patch)).toEqual(['b']);
    expect(apply(items, 'b', 'doing', 0)('doing')).toEqual(['b', 'd']);
    expect(apply(items, 'b', 'doing', 5)('doing')).toEqual(['d', 'b']);
    expect(apply(items, 'b', 'ideas', 0)('ideas')).toEqual(['b']);
  });

  it('gleiche Stelle → keine Änderung', () => {
    expect(moveTo(items, 'b', 'todo', 1)).toEqual({});
    expect(moveTo(items, 'x', 'todo', 1)).toEqual({});
  });

  it('gleiche Sortierwerte (alle 0) bleiben stabil verschiebbar', () => {
    const z = [it_('a', 't', 0), it_('b', 't', 0), it_('c', 't', 0)];
    expect(apply(z, 'c', 't', 1)('t')).toEqual(['a', 'c', 'b']);
  });

  it('between und Spalten', () => {
    expect(between(undefined, undefined)).toBe(0);
    expect(between(1, 2)).toBe(1.5);
    expect(between(undefined, 2)).toBe(1);
    expect(between(4, undefined)).toBe(5);
    expect(moveColumn(DEFAULT_COLUMNS, 0, 2).map(c => c.id)).toEqual(['todo', 'doing', 'ideas', 'done']);
    expect(newColumnId(DEFAULT_COLUMNS, 'To do')).toBe('to-do');
    expect(newColumnId([{ id: 'test', name: 'x', done: false }], 'Test')).toBe('test-2');
    expect(newColumnId([], 'Ärger & Co.')).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });
});

describe('Tabelle: Filter, Sortierung, Gruppen', () => {
  const items = [
    it_('a', 'todo', 1, { due: '2026-12-01', tags: ['haus'], priority: 1 }),
    it_('b', 'done', 2, { due: '2026-12-20', priority: 3, notes: 'Garten' }),
    it_('c', 'doing', 3, { tags: ['garten'] }),
  ];
  it('filtert nach Text, Status, Tag, Fälligkeit', () => {
    expect(filterItems(items, { text: 'garten' }, '2026-12-05', '2026-12-06').map(i => i.id)).toEqual(['b', 'c']);
    expect(filterItems(items, { status: 'todo' }, '2026-12-05', '2026-12-06').map(i => i.id)).toEqual(['a']);
    expect(filterItems(items, { tag: 'haus' }, '2026-12-05', '2026-12-06').map(i => i.id)).toEqual(['a']);
    expect(filterItems(items, { due: 'overdue' }, '2026-12-05', '2026-12-06').map(i => i.id)).toEqual(['a']);
    expect(filterItems(items, { due: 'none' }, '2026-12-05', '2026-12-06').map(i => i.id)).toEqual(['c']);
  });
  it('sortiert und gruppiert', () => {
    expect(sortItems(items, 'due', DEFAULT_COLUMNS).map(i => i.id)).toEqual(['a', 'b', 'c']);
    expect(sortItems(items, 'priority', DEFAULT_COLUMNS).map(i => i.id)).toEqual(['b', 'a', 'c']);
    expect(sortItems(items, 'status', DEFAULT_COLUMNS).map(i => i.id)).toEqual(['a', 'c', 'b']);
    expect(groupItems(items, 'status', DEFAULT_COLUMNS).map(g => g.label)).toEqual(['To do', 'In Arbeit', 'Erledigt']);
    expect(groupItems(items, 'priority', DEFAULT_COLUMNS).map(g => g.key)).toEqual(['3', '1', '0']);
  });
});
