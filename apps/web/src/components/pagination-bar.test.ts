import { describe, expect, it } from 'vitest';

import { buildPageSizeOptions } from './pagination-bar.js';

describe('pagination-bar helpers', () => {
  it('merges current pageSize cleanly with defaults in ascending unique order', () => {
    expect(buildPageSizeOptions(20)).toEqual([5, 10, 20, 50]);
    expect(buildPageSizeOptions(24)).toEqual([5, 10, 20, 24, 50]);
    expect(buildPageSizeOptions(10, [10, 20, 50])).toEqual([10, 20, 50]);
  });

  it('filters out invalid non-positive sizes', () => {
    expect(buildPageSizeOptions(20, [0, -5, 15, 30])).toEqual([15, 20, 30]);
  });
});
