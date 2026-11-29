import { describe, expect, it } from 'vitest';
import { fitPage, utf8Length, type FitInput } from '../../src/api/paging.js';

interface Item {
  id: number;
  text: string;
}

const envelope = (items: string, nextCursor: string | undefined): string =>
  nextCursor === undefined ? `{"items":[${items}]}` : `{"items":[${items}],"nextCursor":"${nextCursor}"}`;

function input(candidates: Item[], limit: number, cap = 1_048_576): FitInput<Item> {
  return {
    candidates,
    limit,
    envelope,
    serialise: (item) => JSON.stringify(item),
    cursorFor: (item) => `c${item.id}`,
    cap,
  };
}

const items = (n: number, text = 'x'): Item[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, text }));

describe('fitPage', () => {
  it('cuts by limit and gives a cursor for the last item when a candidate follows', () => {
    const result = fitPage(input(items(4), 3));
    expect(result.items).toHaveLength(3);
    expect(result.nextCursor).toBe('c3');
    expect(JSON.parse(result.body)).toEqual({ items: items(3), nextCursor: 'c3' });
  });

  it('leaves nextCursor out of the last page', () => {
    const result = fitPage(input(items(2), 3));
    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).toBeUndefined();
    expect(result).not.toHaveProperty('nextCursor');
    expect(JSON.parse(result.body)).toEqual({ items: items(2) });
  });

  it('answers an empty page without a cursor', () => {
    const result = fitPage(input([], 50));
    expect(result).toEqual({ items: [], body: '{"items":[]}' });
  });

  it('cuts by cap, keeping the body within the cap, with a cursor', () => {
    const all = items(10, 'y'.repeat(40));
    const full = fitPage(input(all, 10)).body;
    const cap = Math.floor(utf8Length(full) / 2);
    const result = fitPage(input(all, 10, cap));
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.length).toBeLessThan(10);
    expect(utf8Length(result.body)).toBeLessThanOrEqual(cap);
    expect(result.nextCursor).toBe(`c${result.items.length}`);
    // One more item would have broken the cap.
    const bigger = envelope(
      all.slice(0, result.items.length + 1).map((item) => JSON.stringify(item)).join(','),
      `c${result.items.length + 1}`,
    );
    expect(utf8Length(bigger)).toBeGreaterThan(cap);
  });

  it('fits a page exactly at the cap', () => {
    const all = items(3);
    const exact = utf8Length(fitPage(input(all, 2)).body);
    const result = fitPage(input(all, 2, exact));
    expect(result.items).toHaveLength(2);
    expect(utf8Length(result.body)).toBe(exact);
    expect(fitPage(input(all, 2, exact - 1)).items).toHaveLength(1);
  });

  it('returns one item over the cap alone, with a cursor when more follow', () => {
    const all = [{ id: 1, text: 'z'.repeat(500) }, ...items(3).map((item) => ({ ...item, id: item.id + 1 }))];
    const result = fitPage(input(all, 50, 100));
    expect(result.items).toEqual([JSON.stringify(all[0])]);
    expect(result.nextCursor).toBe('c1');
    expect(utf8Length(result.body)).toBeGreaterThan(100);
  });

  it('returns one item over the cap alone without a cursor when it is the last', () => {
    const result = fitPage(input([{ id: 1, text: 'z'.repeat(500) }], 50, 100));
    expect(result.items).toHaveLength(1);
    expect(result.nextCursor).toBeUndefined();
  });

  it('counts UTF-8 bytes, not code units', () => {
    expect(utf8Length('a')).toBe(1);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
    expect(utf8Length('😀')).toBe(4);
    expect(utf8Length('\ud800')).toBe(3);
  });
});
