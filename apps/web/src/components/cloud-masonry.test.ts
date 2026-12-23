import { describe, expect, it } from 'vitest';
import {
  distributeMasonryColumns,
  formatMasonryAspectRatio,
  resolveMasonryHeightRatio,
} from './cloud-masonry.js';

describe('cloud-masonry shortest-column layout', () => {
  it('clamps extreme aspect ratios and falls back to 1 when dimensions are missing', () => {
    expect(resolveMasonryHeightRatio({ width: 1000, height: 1000 })).toBe(1);
    expect(resolveMasonryHeightRatio({ width: 1000, height: 1500 })).toBe(1.5);
    expect(resolveMasonryHeightRatio({ width: 2000, height: 400 })).toBe(0.5);
    expect(resolveMasonryHeightRatio({ width: 400, height: 2400 })).toBe(2.0);
    expect(resolveMasonryHeightRatio({ width: 0, height: 800 })).toBe(1);
    expect(resolveMasonryHeightRatio({ width: undefined, height: null })).toBe(1);

    expect(formatMasonryAspectRatio({ width: 1000, height: 2000 })).toBe('0.5');
    expect(formatMasonryAspectRatio({ width: 2000, height: 1000 })).toBe('2');
  });

  it('distributes items to the shortest column with stable left-first tie breaking', () => {
    const items = [
      { id: 'tall', width: 1000, height: 2000 }, // ratio 2.0 -> col 0
      { id: 'short-1', width: 2000, height: 1000 }, // ratio 0.5 -> col 1
      { id: 'short-2', width: 2000, height: 1000 }, // ratio 0.5 -> col 1 (still shorter than col 0)
      { id: 'square', width: 1000, height: 1000 }, // ratio 1.0 -> col 1 (1.08 < 2.04)
      { id: 'after', width: 1000, height: 1000 }, // ratio 1.0 -> col 0 (2.04 < 2.12)
    ];

    const cols = distributeMasonryColumns(items, 2);
    expect(cols).toHaveLength(2);
    expect(cols[0]?.map((entry) => entry.item.id)).toEqual(['tall', 'after']);
    expect(cols[1]?.map((entry) => entry.item.id)).toEqual([
      'short-1',
      'short-2',
      'square',
    ]);
    expect(cols[0]?.[0]?.index).toBe(0);
    expect(cols[0]?.[1]?.index).toBe(4);
  });

  it('handles 3+ columns and empty input gracefully', () => {
    expect(distributeMasonryColumns([], 3)).toEqual([[], [], []]);

    const items = [
      { id: 'a', width: 1000, height: 1000 },
      { id: 'b', width: 1000, height: 1000 },
      { id: 'c', width: 1000, height: 1000 },
      { id: 'd', width: 1000, height: 1000 },
    ];
    const cols = distributeMasonryColumns(items, 3);
    expect(cols.map((col) => col.map((entry) => entry.item.id))).toEqual([
      ['a', 'd'],
      ['b'],
      ['c'],
    ]);
  });
});
